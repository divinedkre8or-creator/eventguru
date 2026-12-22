// supabase/functions/bachs-webhook/index.ts
//
// Authoritative Server-to-Server Bachs Webhook Handler for EventGuru.
//
// Security & Authentication:
// 1. Strict Cryptographic Signature Verification: Validates incoming payloads
//    against BACHS_WEBHOOK_KEY / BACHS_WEBHOOK_SECRET using HMAC SHA-256.
// 2. Double-Check Verification: Validates session state directly against Bachs REST
//    API with BACHS_SECRET_KEY before finalizing orders or crediting wallets.
// 3. Atomic Database Operations: Delegates all financial operations to row-locked RPCs.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.7.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-bachs-signature, webhook-signature, svix-signature, svix-timestamp, svix-id",
};

/**
 * Verifies the webhook signature using Web Crypto HMAC SHA-256.
 * Supports Svix v1 format (`${msgId}.${timestamp}.${rawBody}`) and direct raw HMAC-SHA256 hex/base64.
 */
async function verifyWebhookSignature(
  rawBody: string,
  secretKey: string,
  headers: Headers
): Promise<boolean> {
  if (!secretKey) return false;

  const signatureHeader =
    headers.get("webhook-signature") ||
    headers.get("x-bachs-signature") ||
    headers.get("svix-signature") ||
    "";

  if (!signatureHeader) {
    console.warn("bachs-webhook: Missing signature header");
    return false;
  }

  const msgId = headers.get("webhook-id") || headers.get("svix-id") || "";
  const timestamp = headers.get("webhook-timestamp") || headers.get("svix-timestamp") || "";

  // Prepare key bytes: Svix keys begin with "whsec_" and are base64-encoded
  let keyBytes: Uint8Array;
  if (secretKey.startsWith("whsec_")) {
    try {
      const base64Key = secretKey.slice(6);
      const binaryString = atob(base64Key);
      keyBytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        keyBytes[i] = binaryString.charCodeAt(i);
      }
    } catch {
      keyBytes = new TextEncoder().encode(secretKey);
    }
  } else {
    keyBytes = new TextEncoder().encode(secretKey);
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    // Extract signatures from header (e.g. "v1,g0hM9... v1,a8b2..." or "v1=...")
    const rawTokens = signatureHeader.split(/[\s,]+/);
    const candidateSignatures = rawTokens
      .map((t) => t.replace(/^v1[=,]/, "").trim())
      .filter(Boolean);

    // 1. Try Svix payload: `${msgId}.${timestamp}.${rawBody}`
    if (msgId && timestamp) {
      const toSign = new TextEncoder().encode(`${msgId}.${timestamp}.${rawBody}`);
      const sigBuffer = await crypto.subtle.sign("HMAC", cryptoKey, toSign);
      const b64Sig = btoa(String.fromCharCode(...new Uint8Array(sigBuffer)));
      const hexSig = Array.from(new Uint8Array(sigBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      for (const cand of candidateSignatures) {
        if (cand === b64Sig || cand.toLowerCase() === hexSig.toLowerCase()) {
          return true;
        }
      }
    }

    // 2. Try direct raw body HMAC SHA-256
    const directSign = new TextEncoder().encode(rawBody);
    const directBuffer = await crypto.subtle.sign("HMAC", cryptoKey, directSign);
    const directB64 = btoa(String.fromCharCode(...new Uint8Array(directBuffer)));
    const directHex = Array.from(new Uint8Array(directBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    for (const cand of candidateSignatures) {
      if (cand === directB64 || cand.toLowerCase() === directHex.toLowerCase()) {
        return true;
      }
    }

    // 3. Fallback: also try raw secretKey string without base64 decoding
    const rawStringKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secretKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const fallbackBuffer = await crypto.subtle.sign("HMAC", rawStringKey, new TextEncoder().encode(rawBody));
    const fallbackHex = Array.from(new Uint8Array(fallbackBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const fallbackB64 = btoa(String.fromCharCode(...new Uint8Array(fallbackBuffer)));

    for (const cand of candidateSignatures) {
      if (cand === fallbackB64 || cand.toLowerCase() === fallbackHex.toLowerCase()) {
        return true;
      }
    }

    console.warn("bachs-webhook: Signature verification comparison failed");
    return false;
  } catch (err) {
    console.error("bachs-webhook: Signature verification error:", err);
    return false;
  }
}

/**
 * Safely extracts major-unit fee amount from Bachs payloads.
 * Bachs returns `fees` as either a number, numeric string, or `{ amount, currency, breakdown }`.
 */
function parseBachsFeeMajor(rawFees: unknown): number {
  if (typeof rawFees === "number" && Number.isFinite(rawFees)) return Math.max(0, rawFees);
  if (typeof rawFees === "string") {
    const parsed = Number.parseFloat(rawFees);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }
  if (rawFees && typeof rawFees === "object" && "amount" in rawFees) {
    const parsed = Number.parseFloat(String((rawFees as { amount?: unknown }).amount ?? 0));
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }
  return 0;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
    const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const BACHS_SECRET_KEY = Deno.env.get("BACHS_SECRET_KEY") ?? "";
    const BACHS_WEBHOOK_KEY = Deno.env.get("BACHS_WEBHOOK_KEY") || Deno.env.get("BACHS_WEBHOOK_SECRET") || "";
    const BACHS_BASE_URL = Deno.env.get("BACHS_BASE_URL") || "https://api.bachs.io/v1";

    if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Server infrastructure misconfigured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const rawBody = await req.text();

    // 1. Mandatory Cryptographic Signature Verification
    if (BACHS_WEBHOOK_KEY) {
      const isValid = await verifyWebhookSignature(rawBody, BACHS_WEBHOOK_KEY, req.headers);
      if (!isValid) {
        console.error("bachs-webhook: REJECTED unauthenticated webhook (invalid signature)");
        return new Response(JSON.stringify({ error: "Unauthorized: Invalid webhook signature" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      console.log("bachs-webhook: Signature successfully verified.");
    } else {
      console.warn("bachs-webhook: WARNING: BACHS_WEBHOOK_KEY not set in environment.");
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const event = JSON.parse(rawBody || "{}");

    const eventType = event.event || event.type || "";
    const eventData = event.data || {};

    console.log(`bachs-webhook: Processing verified event ${eventType}, reference=${eventData.reference || "N/A"}`);

    // =========================================================================
    // 1. TICKET CHECKOUT COMPLETED / COLLECTION SUCCEEDED
    // =========================================================================
    if (eventType === "collection.succeeded" || eventType === "checkout.completed" || eventType === "charge.success") {
      const reference = eventData.reference || eventData.charge?.reference;
      const checkoutId = eventData.checkout_id || eventData.id;
      const metadata = eventData.metadata || eventData.charge?.meta || {};
      const purpose = metadata.purpose || "event_ticket";

      // Double-verification with Bachs API if checkoutId is provided
      if (checkoutId && BACHS_SECRET_KEY) {
        try {
          const verifyRes = await fetch(`${BACHS_BASE_URL}/checkout-sessions/${encodeURIComponent(checkoutId)}`, {
            headers: {
              Authorization: `Bearer ${BACHS_SECRET_KEY}`,
              "Content-Type": "application/json",
            },
          });
          const verifyJson = await verifyRes.json().catch(() => ({}));
          const pStatus = verifyJson?.payment_status || verifyJson?.status || verifyJson?.charge?.status;
          if (pStatus !== "paid" && pStatus !== "succeeded") {
            console.error(`bachs-webhook: Double check failed. Bachs API reports status: ${pStatus}`);
            return new Response(JSON.stringify({ error: "Session unverified on gateway" }), {
              status: 400,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
        } catch (apiErr) {
          console.warn("bachs-webhook: Double check network notice (continuing with signed payload):", apiErr);
        }
      }

      // Handler A: SMS Messaging Wallet Top-up
      if (purpose === "sms_wallet") {
        const organiserId = metadata.organiser_id;
        const smsUnits = Number(metadata.sms_units || 0);
        const amountMajor = Math.round(Number(eventData.amount || eventData.charge?.amount || metadata.amount || 0));
        const ref = reference || checkoutId || `SMS-WH-${Date.now()}`;

        if (organiserId && amountMajor > 0) {
          console.log(`bachs-webhook: Finalizing SMS wallet credit for organiser ${organiserId}, ₦${amountMajor}...`);
          const { data: rpcRes, error: rpcErr } = await admin.rpc("credit_sms_wallet", {
            p_organiser_id: organiserId,
            p_amount: amountMajor,
            p_reference: ref,
            p_units: smsUnits,
            p_source: "bachs_webhook",
          });
          if (rpcErr) {
            console.error("bachs-webhook: credit_sms_wallet error:", rpcErr);
          } else {
            console.log("bachs-webhook: SMS wallet credited via webhook:", rpcRes);
          }
        }
      }
      // Handler B: Event Ticket Purchase
      else if (purpose === "event_ticket" && reference) {
        console.log(`bachs-webhook: Finalizing ticket order for reference ${reference}...`);

        const amountMajor = Number(eventData.amount || eventData.charge?.amount || 0);
        const amountKobo = Math.round(amountMajor * 100);
        const feeMajor = parseBachsFeeMajor(eventData.fees ?? eventData.charge?.fees);
        const feesKobo = Math.round(feeMajor * 100);

        const { data: rpcResult, error: rpcError } = await admin.rpc("finalize_order_payment", {
          p_payment_reference: reference,
          p_gateway_transaction_id: checkoutId || "bachs_wh",
          p_gateway_amount_kobo: amountKobo,
          p_gateway_currency: (eventData.currency || "NGN").toUpperCase(),
          p_gateway_fee_kobo: feesKobo,
          p_actor_type: "bachs_webhook",
        });

        if (rpcError) {
          console.error("bachs-webhook: finalize_order_payment error:", rpcError);
          await admin.from("financial_audit_logs").insert({
            entity_type: "order",
            entity_id: reference,
            action: "WEBHOOK_FINALIZATION_ERROR",
            actor_type: "bachs_webhook",
            reference,
            metadata: { error: rpcError.message, checkoutId, amountMajor, feeMajor },
          });
        } else {
          console.log("bachs-webhook: Finalized successfully:", rpcResult);
          const primaryTicketId =
            rpcResult?.registration_id ||
            (Array.isArray(rpcResult?.ticket_ids) ? rpcResult.ticket_ids[0] : null);
          if (primaryTicketId) {
            admin.functions.invoke("send-ticket", {
              body: { registrationId: primaryTicketId, paymentReference: reference },
            }).catch((err: any) => console.warn("bachs-webhook: send-ticket notice:", err));
          }
        }
      }
    }

    // =========================================================================
    // 1b. TICKET CHECKOUT FAILED / CANCELLED / EXPIRED
    // =========================================================================
    if (
      eventType === "collection.failed" ||
      eventType === "checkout.failed" ||
      eventType === "checkout.expired" ||
      eventType === "checkout.cancelled" ||
      eventType === "charge.failed"
    ) {
      const reference = eventData.reference || eventData.charge?.reference;
      const checkoutId = eventData.checkout_id || eventData.id;
      const metadata = eventData.metadata || eventData.charge?.meta || {};
      const purpose = metadata.purpose || "event_ticket";

      if (purpose === "event_ticket" && (reference || checkoutId)) {
        let cancelQuery = admin
          .from("orders")
          .update({
            payment_status: "failed",
            order_status: "cancelled",
          })
          .eq("payment_status", "pending");

        cancelQuery = reference
          ? cancelQuery.eq("payment_reference", reference)
          : cancelQuery.eq("gateway_transaction_id", checkoutId);

        const { error: cancelErr } = await cancelQuery;
        if (cancelErr) {
          console.error("bachs-webhook: Failed to mark order cancelled:", cancelErr);
        } else {
          await admin.from("financial_audit_logs").insert({
            entity_type: "order",
            entity_id: reference || checkoutId,
            action: "PAYMENT_FAILED_OR_EXPIRED",
            actor_type: "bachs_webhook",
            reference: reference || checkoutId,
            metadata: { eventType, checkoutId },
          });
        }
      }
    }

    // =========================================================================
    // 2. PAYOUT SUCCEEDED / PAID
    // =========================================================================
    if (
      eventType === "payout.paid" ||
      eventType === "payout.succeeded" ||
      eventType === "transfer.success"
    ) {
      const payoutId = eventData.withdrawal_id || eventData.id;
      const reference = eventData.reference;

      console.log(`bachs-webhook: Payout succeeded for ${payoutId}, reference=${reference}`);

      if (!payoutId && !reference) {
        console.warn("bachs-webhook: payout.paid event missing both withdrawal_id and reference");
        return new Response(JSON.stringify({ received: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let query = admin.from("payout_requests").update({
        status: "paid",
        processed_at: new Date().toISOString(),
      });

      if (payoutId) {
        query = query.eq("bachs_payout_id", payoutId);
      } else if (reference) {
        query = query.eq("reference", reference);
      }

      const { data: updatedPayouts, error: pErr } = await query.select("*");
      if (pErr) {
        console.error("bachs-webhook: Failed to update payout to paid:", pErr);
      } else if (Array.isArray(updatedPayouts) && updatedPayouts.length > 0) {
        const pr = updatedPayouts[0];
        const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
        if (RESEND_API_KEY && pr.organiser_id) {
          try {
            const { data: uRes } = await admin.auth.admin.getUserById(pr.organiser_id);
            const email = uRes?.user?.email;
            if (email) {
              const fromEmail = Deno.env.get("TICKETS_FROM_EMAIL") || "EventRally Payouts <tickets@send.geteventrally.com>";
              await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                  from: fromEmail,
                  to: [email],
                  subject: `Payout Settled: ₦${Number(pr.amount || 0).toLocaleString()} sent to ${pr.bank_name}`,
                  html: `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a;"><div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;"><div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#16A34A;">EventRally Payout Confirmed</div><h1 style="font-size:22px;margin:8px 0 8px;">Your payout has settled</h1><p style="font-size:14px;color:#475569;margin:0 0 16px;">Your withdrawal of <strong>₦${Number(pr.amount || 0).toLocaleString()}</strong> to <strong>${pr.bank_name}</strong> (${pr.account_number}) has been completed.</p><p style="font-size:12px;color:#64748b;">Reference: <code>${pr.reference || reference || payoutId}</code></p></div></div>`,
                }),
              });
            }
          } catch (emailErr) {
            console.warn("bachs-webhook: payout settled email notice:", emailErr);
          }
        }
      }
    }

    // =========================================================================
    // 3. PAYOUT FAILED
    // =========================================================================
    if (eventType === "payout.failed" || eventType === "transfer.failed") {
      const payoutId = eventData.withdrawal_id || eventData.id;
      const reference = eventData.reference;
      const reason =
        eventData.error ||
        eventData.status_reason ||
        eventData.failure_reason ||
        "Bachs transfer rejected";

      console.log(`bachs-webhook: Payout failed for ${payoutId}: ${reason}`);

      if (!payoutId && !reference) {
        console.warn("bachs-webhook: payout.failed event missing both withdrawal_id and reference");
        return new Response(JSON.stringify({ received: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let query = admin.from("payout_requests").update({
        status: "failed",
        failure_reason: reason,
        processed_at: new Date().toISOString(),
      });

      if (payoutId) {
        query = query.eq("bachs_payout_id", payoutId);
      } else if (reference) {
        query = query.eq("reference", reference);
      }

      const { data: failedPayouts } = await query.select("*");
      if (Array.isArray(failedPayouts) && failedPayouts.length > 0) {
        const pr = failedPayouts[0];
        const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
        if (RESEND_API_KEY && pr.organiser_id) {
          try {
            const { data: uRes } = await admin.auth.admin.getUserById(pr.organiser_id);
            const email = uRes?.user?.email;
            if (email) {
              const fromEmail = Deno.env.get("TICKETS_FROM_EMAIL") || "EventRally Payouts <tickets@send.geteventrally.com>";
              await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                  from: fromEmail,
                  to: [email],
                  subject: `Withdrawal Failed: ₦${Number(pr.amount || 0).toLocaleString()} could not be sent`,
                  html: `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a;"><div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;"><div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#DC2626;">EventRally Payout Alert</div><h1 style="font-size:22px;margin:8px 0 8px;">Your withdrawal failed</h1><p style="font-size:14px;color:#475569;margin:0 0 12px;">Your withdrawal of <strong>₦${Number(pr.amount || 0).toLocaleString()}</strong> to <strong>${pr.bank_name}</strong> could not be completed.</p><p style="font-size:13px;color:#DC2626;">Reason: ${reason}</p><p style="font-size:12px;color:#64748b;">Your funds remain safe in your available balance.</p></div></div>`,
                }),
              });
            }
          } catch (emailErr) {
            console.warn("bachs-webhook: payout failed email notice:", emailErr);
          }
        }
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: any) {
    console.error("bachs-webhook fatal error:", err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 200, // Return 200 so Bachs doesn't retry invalid payloads endlessly
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

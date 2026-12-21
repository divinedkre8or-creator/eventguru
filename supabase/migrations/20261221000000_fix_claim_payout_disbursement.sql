-- Fix claim_payout_disbursement failure caused by pgcrypto living in `extensions` schema
-- while the function had `SET search_path = public` (throwing: function gen_random_bytes(integer) does not exist).

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_payout_disbursement(
  p_organiser_id UUID,
  p_requested_amount NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_net_revenue NUMERIC(12,2) := 0;
  v_settled_total NUMERIC(12,2) := 0;
  v_pending_total NUMERIC(12,2) := 0;
  v_available NUMERIC(12,2) := 0;
  v_disburse_amount NUMERIC(12,2);
  v_payout_id UUID;
  v_reference TEXT;
  v_idempotency_key TEXT;
  v_profile RECORD;
BEGIN
  -- 1. Acquire transaction advisory lock specific to this organiser (prevents concurrent race)
  PERFORM pg_advisory_xact_lock(hashtext('payout_' || p_organiser_id::text));

  -- 2. Verify bank profile exists
  SELECT * INTO v_profile
  FROM public.organizer_payout_profiles
  WHERE organiser_id = p_organiser_id;

  IF NOT FOUND OR v_profile.account_number IS NULL OR v_profile.bank_name IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'No verified bank account found. Please save and verify payout bank details first.'
    );
  END IF;

  -- 3. Compute net revenue from paid orders
  SELECT COALESCE(SUM(organiser_net), 0) INTO v_net_revenue
  FROM public.orders
  WHERE organiser_id = p_organiser_id
    AND payment_status = 'paid';

  -- 4. Compute settled and in-flight payouts
  SELECT
    COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN status IN ('pending', 'processing') THEN amount ELSE 0 END), 0)
  INTO v_settled_total, v_pending_total
  FROM public.payout_requests
  WHERE organiser_id = p_organiser_id;

  v_available := GREATEST(0, v_net_revenue - v_settled_total - v_pending_total);

  -- Determine amount to disburse
  IF p_requested_amount IS NOT NULL AND p_requested_amount > 0 THEN
    v_disburse_amount := ROUND(p_requested_amount, 2);
  ELSE
    v_disburse_amount := v_available;
  END IF;

  IF v_disburse_amount <= 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Available balance is ₦0.00. No funds to withdraw.',
      'available', v_available
    );
  END IF;

  IF v_disburse_amount > v_available THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Requested amount (₦' || v_disburse_amount || ') exceeds available balance (₦' || v_available || ')',
      'available', v_available
    );
  END IF;

  -- 5. Atomically insert payout_requests with status 'processing'
  v_payout_id := gen_random_uuid();
  v_idempotency_key := 'evr_pout_' || v_payout_id;
  v_reference := 'EVR-POUT-' || EXTRACT(EPOCH FROM now())::BIGINT || '-' || UPPER(SUBSTRING(encode(extensions.gen_random_bytes(4), 'hex') FROM 1 FOR 6));

  INSERT INTO public.payout_requests (
    id,
    organiser_id,
    amount,
    currency,
    bank_name,
    account_number,
    account_name,
    status,
    payout_gateway,
    destination_id,
    idempotency_key,
    reference,
    admin_notes,
    created_at
  ) VALUES (
    v_payout_id,
    p_organiser_id,
    v_disburse_amount,
    'NGN',
    v_profile.bank_name,
    v_profile.account_number,
    v_profile.account_name,
    'processing',
    'bachs',
    v_profile.bachs_destination_id,
    v_idempotency_key,
    v_reference,
    'Instant withdrawal initiated by organizer via Bachs',
    now()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'payout_id', v_payout_id,
    'amount', v_disburse_amount,
    'reference', v_reference,
    'idempotency_key', v_idempotency_key,
    'available_after', (v_available - v_disburse_amount),
    'bank_name', v_profile.bank_name,
    'account_number', v_profile.account_number,
    'account_name', v_profile.account_name,
    'bank_code', COALESCE(v_profile.bank_code, '058'),
    'destination_id', v_profile.bachs_destination_id
  );
END;
$$;

COMMIT;

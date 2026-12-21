import { useState, useEffect } from "react";
import { 
  CreditCard, Search, Download, CheckCircle2, Loader2, ArrowDownRight, ArrowUpRight,
  Building2, ShieldCheck, RefreshCw, Check, X, AlertCircle, FileText
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

interface OrderRow {
  id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  quantity: number;
  subtotal: number;
  platform_fee: number;
  gateway_fee: number;
  organiser_net: number;
  payment_reference: string;
  gateway_transaction_id?: string;
  created_at: string;
  event_title: string;
  payment_status: string;
  order_status: string;
}

interface AdminPayoutRow {
  id: string;
  organiser_id: string;
  organiser_name?: string;
  amount: number;
  bank_name: string;
  account_number: string;
  account_name: string;
  status: "pending" | "processing" | "paid" | "failed" | "cancelled";
  reference?: string;
  admin_notes?: string;
  created_at: string;
}

const AdminTransactions = () => {
  const [activeTab, setActiveTab] = useState<"orders" | "payouts">("orders");
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [payouts, setPayouts] = useState<AdminPayoutRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("paid");
  const [syncingPending, setSyncingPending] = useState(false);

  // Payout action modal / dialog state
  const [processingPayoutId, setProcessingPayoutId] = useState<string | null>(null);
  const [disbursingBachsId, setDisbursingBachsId] = useState<string | null>(null);
  const [settlementRef, setSettlementRef] = useState("");

  const fetchAdminData = async () => {
    setLoading(true);
    try {
      // 1. Fetch Events map
      const { data: events } = await supabase.from("events").select("id, title");
      const eventMap = new Map((events || []).map((e) => [e.id, e.title]));

      // 2. Fetch Profiles map
      const { data: profiles } = await supabase.from("profiles").select("user_id, full_name");
      const profileMap = new Map((profiles || []).map((p) => [p.user_id, p.full_name || "Organizer"]));

      // 3. Fetch Orders
      const { data: ordersData, error: ordersErr } = await (supabase.from as any)("orders")
        .select("*")
        .order("created_at", { ascending: false });

      if (ordersData && ordersData.length > 0) {
        const orderRows: OrderRow[] = ordersData.map((o: any) => ({
          id: o.id,
          customer_name: o.customer_name,
          customer_email: o.customer_email,
          customer_phone: o.customer_phone || "N/A",
          quantity: o.quantity || 1,
          subtotal: Number(o.subtotal) || Number(o.amount_paid) || 0,
          platform_fee: Number(o.platform_fee) || 0,
          gateway_fee: Number(o.gateway_fee) || 0,
          organiser_net: Number(o.organiser_net) || 0,
          payment_reference: o.payment_reference || "N/A",
          gateway_transaction_id: o.gateway_transaction_id,
          created_at: new Date(o.created_at).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
          event_title: eventMap.get(o.event_id) || "Event",
          payment_status: o.payment_status || "pending",
          order_status: o.order_status || "pending",
        }));
        setOrders(orderRows);
      } else {
        // Fallback to registrations table if orders table is currently empty
        const { data: regs } = await supabase
          .from("registrations")
          .select("id, full_name, email, phone, amount_paid, payment_reference, created_at, event_id, status")
          .order("created_at", { ascending: false });

        const legacyRows: OrderRow[] = (regs || []).map((r) => {
          const amt = Number(r.amount_paid) || 0;
          const fee = Math.round(amt * 0.025);
          return {
            id: r.id,
            customer_name: r.full_name,
            customer_email: r.email,
            customer_phone: r.phone || "N/A",
            quantity: 1,
            subtotal: amt,
            platform_fee: fee,
            gateway_fee: 0,
            organiser_net: Math.max(0, amt - fee),
            payment_reference: r.payment_reference || "Free Registration",
            created_at: new Date(r.created_at).toLocaleDateString("en-GB", {
              day: "numeric",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }),
            event_title: eventMap.get(r.event_id) || "Event",
            payment_status: amt > 0 ? "paid" : "free",
            order_status: "completed",
          };
        });
        setOrders(legacyRows);
      }

      // 4. Fetch Payout Requests
      const { data: payoutsData } = await (supabase.from as any)("payout_requests")
        .select("*")
        .order("created_at", { ascending: false });

      if (payoutsData) {
        const formattedPayouts: AdminPayoutRow[] = payoutsData.map((p: any) => ({
          id: p.id,
          organiser_id: p.organiser_id,
          organiser_name: profileMap.get(p.organiser_id) || "Organizer Account",
          amount: Number(p.amount) || 0,
          bank_name: p.bank_name,
          account_number: p.account_number,
          account_name: p.account_name,
          status: p.status,
          reference: p.reference,
          admin_notes: p.admin_notes,
          created_at: new Date(p.created_at).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
          }),
        }));
        setPayouts(formattedPayouts);
      }
    } catch (err) {
      console.error("Failed to load admin transactions:", err);
      toast.error("Error loading financial ledger");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAdminData();
  }, []);

  const handleSettlePayout = async (payoutId: string, markStatus: "paid" | "cancelled") => {
    try {
      const updatePayload: Record<string, any> = {
        status: markStatus,
        processed_at: new Date().toISOString(),
      };
      if (settlementRef.trim()) {
        updatePayload.reference = settlementRef.trim();
      }

      const { error } = await (supabase.from as any)("payout_requests")
        .update(updatePayload)
        .eq("id", payoutId);

      if (error) throw error;

      // Log to audit log
      await (supabase.from as any)("financial_audit_logs").insert({
        entity_type: "payout",
        entity_id: payoutId,
        action: markStatus === "paid" ? "PAYOUT_COMPLETED" : "PAYOUT_CANCELLED",
        actor_type: "admin",
        reference: settlementRef.trim() || undefined,
        metadata: { payoutId, status: markStatus },
      });

      toast.success(`Payout marked as ${markStatus.toUpperCase()}`);
      setProcessingPayoutId(null);
      setSettlementRef("");
      await fetchAdminData();
    } catch (err: any) {
      console.error("Payout settlement error:", err);
      toast.error(err.message || "Failed to update payout status");
    }
  };

  const handleExecuteBachsPayout = async (payoutId: string) => {
    setDisbursingBachsId(payoutId);
    try {
      const { data, error } = await supabase.functions.invoke("bachs-payout", {
        body: { payoutRequestId: payoutId },
      });

      if (error || !data?.ok) {
        throw new Error(data?.error || error?.message || "Failed to disburse payout via Bachs");
      }

      toast.success(`Payout disbursed via Bachs! Reference: ${data.reference}`);
      await fetchAdminData();
    } catch (err: any) {
      console.error("Admin Bachs payout error:", err);
      toast.error(err.message || "Failed to disburse payout via Bachs");
    } finally {
      setDisbursingBachsId(null);
    }
  };

  const handleSyncPending = async () => {
    setSyncingPending(true);
    try {
      const { data, error } = await supabase.functions.invoke("bachs-checkout", {
        body: { action: "reconcile_pending" },
      });
      if (error || !data?.ok) {
        throw new Error(data?.error || error?.message || "Failed to reconcile pending orders");
      }
      toast.success(
        `Synced ${data.checked} pending order(s): ${data.finalized} paid, ${data.cancelled} cancelled, ${data.stillPending} open.`
      );
      await fetchAdminData();
    } catch (err: any) {
      console.error("Reconcile pending error:", err);
      toast.error(err.message || "Failed to sync pending payments");
    } finally {
      setSyncingPending(false);
    }
  };

  const filteredOrders = orders.filter((tx) => {
    const matchSearch =
      tx.customer_name.toLowerCase().includes(search.toLowerCase()) ||
      tx.customer_email.toLowerCase().includes(search.toLowerCase()) ||
      tx.payment_reference.toLowerCase().includes(search.toLowerCase()) ||
      tx.event_title.toLowerCase().includes(search.toLowerCase());

    const matchStatus =
      statusFilter === "all" ||
      (statusFilter === "paid" && tx.payment_status === "paid") ||
      (statusFilter === "pending" && tx.payment_status === "pending") ||
      (statusFilter === "failed" && (tx.payment_status === "failed" || tx.order_status === "cancelled")) ||
      (statusFilter === "free" && tx.payment_status === "free");

    return matchSearch && matchStatus;
  });

  // Authoritative totals reflect ONLY confirmed paid transactions.
  const paidOrders = filteredOrders.filter((t) => t.payment_status === "paid");
  const totalVolume = paidOrders.reduce((sum, t) => sum + t.subtotal, 0);
  const totalPlatformFees = paidOrders.reduce((sum, t) => sum + t.platform_fee, 0);
  const totalOrganiserNet = paidOrders.reduce((sum, t) => sum + t.organiser_net, 0);

  const handleExportCSV = () => {
    if (filteredOrders.length === 0) {
      toast.error("No transactions to export");
      return;
    }

    const csvRows = [
      ["Date", "Customer Name", "Email", "Event", "Tickets Qty", "Gross (NGN)", "Platform Fee (NGN)", "Organizer Net (NGN)", "Reference", "Status"],
      ...filteredOrders.map((t) => [
        t.created_at,
        t.customer_name,
        t.customer_email,
        t.event_title,
        t.quantity,
        t.subtotal,
        t.platform_fee,
        t.organiser_net,
        t.payment_reference,
        t.payment_status,
      ]),
    ];

    const csvContent = "data:text/csv;charset=utf-8," + csvRows.map((e) => e.join(",")).join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `platform_ledger_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    toast.success("Authoritative ledger CSV downloaded!");
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto font-sans pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <div className="text-[11px] font-mono font-bold uppercase tracking-wider bg-primary/10 text-primary px-2.5 py-1 rounded inline-block mb-2 font-bold">
            SUPER ADMIN FINANCIAL CENTER
          </div>
          <h1 className="font-heading text-3xl font-black text-foreground tracking-tight">Platform Financial Ledger</h1>
          <p className="text-muted-foreground text-xs font-medium mt-1">
            Authoritative order snapshots, platform commission splits, and bank payout reconciliation desk.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleSyncPending}
            variant="secondary"
            size="sm"
            className="text-xs font-bold h-9 gap-1.5"
            disabled={syncingPending || loading}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingPending ? "animate-spin" : ""}`} /> Sync Pending
          </Button>

          <Button
            onClick={fetchAdminData}
            variant="outline"
            size="sm"
            className="text-xs font-bold h-9 border-border gap-1.5"
            disabled={loading}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>

          <Button
            onClick={handleExportCSV}
            variant="outline"
            className="border-border text-foreground font-bold text-xs h-9 px-4 rounded-lg hover:bg-muted flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" /> Export CSV
          </Button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-border gap-4 sm:gap-6 overflow-x-auto no-scrollbar">
        <button
          onClick={() => setActiveTab("orders")}
          className={`pb-3 text-xs font-mono font-bold uppercase tracking-wider transition-all border-b-2 whitespace-nowrap ${
            activeTab === "orders"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Orders & Transactions ({orders.length})
        </button>
        <button
          onClick={() => setActiveTab("payouts")}
          className={`pb-3 text-xs font-mono font-bold uppercase tracking-wider transition-all border-b-2 flex items-center gap-2 whitespace-nowrap ${
            activeTab === "payouts"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Payout Requests & Settlements ({payouts.filter((p) => p.status === "pending").length} Pending)
        </button>
      </div>

      {activeTab === "orders" ? (
        <>
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
            <div className="bg-card border border-border rounded-xl p-4 shadow-xs">
              <span className="text-[11px] font-mono font-bold uppercase text-muted-foreground">Total Filtered Gross</span>
              <div className="text-2xl font-black font-heading text-foreground mt-1">₦{totalVolume.toLocaleString()}</div>
            </div>
            <div className="bg-card border border-border rounded-xl p-4 shadow-xs">
              <span className="text-[11px] font-mono font-bold uppercase text-muted-foreground">Platform Fees Earned (2.5%)</span>
              <div className="text-2xl font-black font-heading text-primary mt-1">₦{totalPlatformFees.toLocaleString()}</div>
            </div>
            <div className="bg-card border border-border rounded-xl p-4 shadow-xs">
              <span className="text-[11px] font-mono font-bold uppercase text-muted-foreground">Organizer Net Allocated</span>
              <div className="text-2xl font-black font-heading text-chart-green mt-1">₦{totalOrganiserNet.toLocaleString()}</div>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search by buyer, event, or ref..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 bg-card border-border text-xs h-9 rounded-lg w-full"
              />
            </div>

            <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
              {[
                { key: "paid", label: "Paid" },
                { key: "pending", label: "Pending" },
                { key: "failed", label: "Failed / Cancelled" },
                { key: "free", label: "Free" },
                { key: "all", label: "All" },
              ].map((tf) => (
                <button
                  key={tf.key}
                  onClick={() => setStatusFilter(tf.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold border transition-all whitespace-nowrap ${
                    statusFilter === tf.key
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-card text-muted-foreground border-border hover:bg-muted"
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>

          {/* Orders Table & Mobile Cards */}
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-xs">
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto w-full max-w-full">
              <table className="w-full min-w-[850px] text-left border-collapse">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Date</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Buyer</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Event</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Qty</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Gross</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Platform Fee</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Gateway Fee</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Net</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Reference</th>
                    <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3 text-muted-foreground text-xs font-mono">{o.created_at}</td>
                      <td className="px-4 py-3 text-foreground text-xs font-bold">
                        {o.customer_name}
                        <span className="block text-[10px] text-muted-foreground font-normal">{o.customer_email}</span>
                      </td>
                      <td className="px-4 py-3 text-foreground text-xs font-medium">{o.event_title}</td>
                      <td className="px-4 py-3 text-foreground text-xs font-mono">{o.quantity}</td>
                      <td className="px-4 py-3 text-foreground text-xs font-mono font-bold">₦{o.subtotal.toLocaleString()}</td>
                      <td className="px-4 py-3 text-primary text-xs font-mono">₦{o.platform_fee.toLocaleString()}</td>
                      <td className="px-4 py-3 text-destructive/80 text-xs font-mono">₦{(o.gateway_fee || 0).toLocaleString()}</td>
                      <td className="px-4 py-3 text-chart-green text-xs font-mono font-bold">₦{o.organiser_net.toLocaleString()}</td>
                      <td className="px-4 py-3 text-muted-foreground text-xs font-mono">{o.payment_reference}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                          o.payment_status === "paid"
                            ? "bg-chart-green/10 text-chart-green"
                            : o.payment_status === "free"
                            ? "bg-chart-blue/10 text-chart-blue"
                            : o.payment_status === "failed" || o.order_status === "cancelled"
                            ? "bg-destructive/10 text-destructive"
                            : "bg-amber-500/10 text-amber-500"
                        }`}>
                          {o.order_status === "cancelled" || o.payment_status === "failed" ? "cancelled" : o.payment_status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="block md:hidden divide-y divide-border">
              {filteredOrders.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">No orders matching your criteria.</div>
              ) : (
                filteredOrders.map((o) => (
                  <div key={o.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-foreground truncate">{o.customer_name}</div>
                        <div className="text-[11px] text-muted-foreground truncate">{o.customer_email}</div>
                      </div>
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase shrink-0 ${
                        o.payment_status === "paid"
                          ? "bg-chart-green/10 text-chart-green"
                          : o.payment_status === "free"
                          ? "bg-chart-blue/10 text-chart-blue"
                          : o.payment_status === "failed" || o.order_status === "cancelled"
                          ? "bg-destructive/10 text-destructive"
                          : "bg-amber-500/10 text-amber-500"
                      }`}>
                        {o.order_status === "cancelled" || o.payment_status === "failed" ? "cancelled" : o.payment_status}
                      </span>
                    </div>

                    <div className="text-xs font-medium text-foreground bg-muted/30 p-2.5 rounded-lg border border-border">
                      <div className="line-clamp-1">{o.event_title}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">Qty: {o.quantity} • {o.created_at}</div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs font-mono bg-muted/20 p-2.5 rounded-lg border border-border">
                      <div>
                        <span className="text-[10px] text-muted-foreground uppercase block">Gross</span>
                        <span className="font-bold text-foreground">₦{o.subtotal.toLocaleString()}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-muted-foreground uppercase block">Net Organiser</span>
                        <span className="font-bold text-chart-green">₦{o.organiser_net.toLocaleString()}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-muted-foreground uppercase block">Platform Fee</span>
                        <span className="text-primary font-medium">₦{o.platform_fee.toLocaleString()}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-muted-foreground uppercase block">Gateway Fee</span>
                        <span className="text-destructive/80 font-medium">₦{(o.gateway_fee || 0).toLocaleString()}</span>
                      </div>
                    </div>

                    <div className="text-[10px] font-mono text-muted-foreground break-all">
                      Ref: <span className="text-foreground">{o.payment_reference}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      ) : (
        /* Payout Requests Desk */
        <div className="space-y-4">
          <div className="bg-muted/40 border border-border p-4 rounded-xl text-xs space-y-1">
            <span className="font-bold text-foreground font-mono uppercase">Administrative Settlement Guidelines:</span>
            <p className="text-muted-foreground">
              Review verified commercial bank account information below. Disburse payouts instantly via automated Bachs transfer, or enter manual transfer reference and mark as Paid.
            </p>
          </div>

          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-xs">
            {payouts.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted-foreground">No organizer payout requests found.</div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto w-full">
                  <table className="w-full min-w-[800px] text-left border-collapse">
                    <thead>
                      <tr className="border-b border-border bg-muted/40">
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Date</th>
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Organizer</th>
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Amount</th>
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Bank Destination</th>
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Status</th>
                        <th className="px-4 py-2.5 text-muted-foreground text-[11px] font-mono font-bold uppercase">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {payouts.map((pr) => (
                        <tr key={pr.id} className="hover:bg-muted/30 transition-colors">
                          <td className="px-4 py-3 text-muted-foreground text-xs font-mono">{pr.created_at}</td>
                          <td className="px-4 py-3 text-foreground text-xs font-bold">{pr.organiser_name}</td>
                          <td className="px-4 py-3 text-foreground text-xs font-mono font-bold">₦{pr.amount.toLocaleString()}</td>
                          <td className="px-4 py-3 text-xs text-foreground">
                            {pr.bank_name} • <span className="font-mono">{pr.account_number}</span>
                            <span className="block text-[10px] text-muted-foreground">{pr.account_name}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                              pr.status === "paid"
                                ? "bg-chart-green/10 text-chart-green"
                                : pr.status === "pending"
                                ? "bg-amber-500/10 text-amber-500"
                                : "bg-destructive/10 text-destructive"
                            }`}>
                              {pr.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {pr.status === "pending" ? (
                              processingPayoutId === pr.id ? (
                                <div className="flex items-center gap-2">
                                  <Input
                                    placeholder="Bank transfer ref..."
                                    value={settlementRef}
                                    onChange={(e) => setSettlementRef(e.target.value)}
                                    className="h-8 text-xs w-36 bg-background"
                                  />
                                  <Button
                                    size="sm"
                                    onClick={() => handleSettlePayout(pr.id, "paid")}
                                    className="h-8 text-xs font-bold bg-chart-green hover:bg-chart-green/90 text-white"
                                  >
                                    Confirm
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setProcessingPayoutId(null)}
                                    className="h-8 text-xs"
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <Button
                                    size="sm"
                                    onClick={() => handleExecuteBachsPayout(pr.id)}
                                    disabled={disbursingBachsId === pr.id}
                                    className="h-7 text-xs font-bold bg-secondary hover:bg-secondary/90 text-secondary-foreground shadow-xs gap-1"
                                  >
                                    {disbursingBachsId === pr.id ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <ArrowUpRight className="w-3 h-3" />
                                    )}
                                    Disburse via Bachs
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setProcessingPayoutId(pr.id)}
                                    className="h-7 text-xs font-medium text-muted-foreground border-border hover:bg-muted"
                                  >
                                    Manual Settle
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => handleSettlePayout(pr.id, "cancelled")}
                                    className="h-7 text-xs text-destructive hover:bg-destructive/10"
                                  >
                                    Decline
                                  </Button>
                                </div>
                              )
                            ) : (
                              <span className="text-[11px] text-muted-foreground font-mono">{pr.reference || "Completed"}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="block md:hidden divide-y divide-border">
                  {payouts.map((pr) => (
                    <div key={pr.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-xs text-foreground">{pr.organiser_name}</div>
                          <div className="text-[10px] text-muted-foreground font-mono">{pr.created_at}</div>
                        </div>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase shrink-0 ${
                          pr.status === "paid"
                            ? "bg-chart-green/10 text-chart-green"
                            : pr.status === "pending"
                            ? "bg-amber-500/10 text-amber-500"
                            : "bg-destructive/10 text-destructive"
                        }`}>
                          {pr.status}
                        </span>
                      </div>

                      <div className="bg-muted/30 p-2.5 rounded-lg border border-border">
                        <span className="text-[10px] text-muted-foreground uppercase block font-mono">Disbursement Amount</span>
                        <span className="text-lg font-black font-mono text-foreground">₦{pr.amount.toLocaleString()}</span>
                      </div>

                      <div className="text-xs bg-muted/20 p-2.5 rounded-lg border border-border">
                        <span className="text-[10px] text-muted-foreground uppercase block font-mono">Bank Account</span>
                        <div className="font-bold text-foreground mt-0.5">{pr.bank_name}</div>
                        <div className="font-mono text-xs text-primary font-bold">{pr.account_number}</div>
                        <div className="text-[11px] text-muted-foreground">{pr.account_name}</div>
                      </div>

                      {pr.status === "pending" ? (
                        processingPayoutId === pr.id ? (
                          <div className="space-y-2 pt-1">
                            <Input
                              placeholder="Bank transfer ref..."
                              value={settlementRef}
                              onChange={(e) => setSettlementRef(e.target.value)}
                              className="h-8 text-xs w-full bg-background font-mono"
                            />
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                onClick={() => handleSettlePayout(pr.id, "paid")}
                                className="h-8 text-xs font-bold bg-chart-green hover:bg-chart-green/90 text-white flex-1"
                              >
                                Confirm Settlement
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setProcessingPayoutId(null)}
                                className="h-8 text-xs"
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-2 pt-1">
                            <Button
                              size="sm"
                              onClick={() => handleExecuteBachsPayout(pr.id)}
                              disabled={disbursingBachsId === pr.id}
                              className="h-8 text-xs font-bold bg-secondary hover:bg-secondary/90 text-secondary-foreground shadow-xs gap-1.5 w-full"
                            >
                              {disbursingBachsId === pr.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              )}
                              Disburse via Bachs
                            </Button>
                            <div className="flex items-center gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setProcessingPayoutId(pr.id)}
                                className="h-7 text-xs font-medium text-muted-foreground border-border hover:bg-muted flex-1"
                              >
                                Manual Settle
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleSettlePayout(pr.id, "cancelled")}
                                className="h-7 text-xs text-destructive hover:bg-destructive/10"
                              >
                                Decline
                              </Button>
                            </div>
                          </div>
                        )
                      ) : (
                        <div className="text-[10px] font-mono text-muted-foreground pt-1">
                          Settlement Ref: <span className="text-foreground">{pr.reference || "Completed"}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminTransactions;

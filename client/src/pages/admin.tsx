import React, { useEffect, useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { apiJson } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

// Readable message from a failed admin API call.
function apiErrorMessage(err: any, fallback: string): string {
  try {
    const body = JSON.parse(String(err?.body || ""));
    return String(body?.message || body?.error || fallback);
  } catch {
    return fallback;
  }
}

/* ── Types ─────────────────────────────────────────────── */
interface PromoCodeRow {
  id: number;
  code: string;
  normalizedCode: string;
  isActive: boolean;
  expiresAt: string | null;
  maxRedemptions: number | null;
  redemptionsCount: number;
  trialDays: number;
  creditsGranted: number;
  createdAt: string;
  updatedAt: string;
}

interface SummaryData {
  totalAgencies: number;
  activeSubscriptions: number;
  trialUsers: number;
  imagesLast30Days: number;
}

interface AgencyRow {
  agencyId: string;
  agencyName: string;
  planTier: string | null;
  subscriptionStatus: string;
  stripeCustomerId: string | null;
  seats: number;
  monthlyIncluded: number;
  usedThisMonth: number;
  remainingThisMonth: number;
  trialRemaining: number;
  addonBalance: number;
  createdAt: string;
  lastActiveAt: string | null;
  usagePercent: number;
  isNearLimit: boolean;
  isInactive: boolean;
}

interface AgencyDetail {
  agencyId: string;
  agencyName: string;
  planTier: string | null;
  subscriptionStatus: string;
  stripeCustomerId: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  createdAt: string;
  seats: number;
  monthlyIncluded: number;
  usedThisMonth: number;
  remainingThisMonth: number;
  trialRemaining: number;
  addonBalance: number;
  lastActiveAt: string | null;
  // Credits as the app charges them (this billing period), from the server.
  credits?: {
    periodKey: string;
    includedLimit: number;
    includedUsed: number;
    includedRemaining: number;
    extraUsed: number;
    packCreditsRemaining: number;
    listingPackCredits: number;
    totalRemaining: number;
  } | null;
  usage: {
    totalImagesProcessed: number;
    imagesThisMonth: number;
    retryCount: number;
    editCount: number;
  };
  users: Array<{
    id: string;
    email: string;
    role: string;
    createdAt: string;
  }>;
}

type SortKey = keyof AgencyRow;
type SortDir = "asc" | "desc";

/* ── Helpers ───────────────────────────────────────────── */

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("en-NZ", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "—";
  }
}

function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const diff = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diff / 86400000);
  if (days < 1) return "Today";
  if (days === 1) return "1d ago";
  if (days < 30) return `${days}d ago`;
  return fmtDate(iso);
}

function statusColor(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "bg-green-100 text-green-800";
    case "TRIAL":
      return "bg-blue-100 text-blue-800";
    case "PAST_DUE":
      return "bg-orange-100 text-orange-800";
    case "CANCELLED":
      return "bg-red-100 text-red-800";
    default:
      return "bg-gray-100 text-gray-800";
  }
}

/* ── Component ─────────────────────────────────────────── */

export default function AdminDashboard() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [agencies, setAgencies] = useState<AgencyRow[]>([]);
  const [promoCodes, setPromoCodes] = useState<PromoCodeRow[]>([]);
  const [detail, setDetail] = useState<AgencyDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [promoBusyId, setPromoBusyId] = useState<number | null>(null);
  // Account actions in the agency detail: change login email, make owner.
  const [emailTarget, setEmailTarget] = useState<{ id: string; email: string; role: string } | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  // Delete a junk agency (never used; the server checks, see agencyDelete).
  const [deleteCheck, setDeleteCheck] = useState<{ ok: boolean; reasons: string[]; users: Array<{ id: string; email: string }> } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [creatingPromo, setCreatingPromo] = useState(false);

  const [newPromoCode, setNewPromoCode] = useState("");
  const [newPromoCredits, setNewPromoCredits] = useState("75");
  const [newPromoDays, setNewPromoDays] = useState("30");
  const [newPromoMaxRedemptions, setNewPromoMaxRedemptions] = useState("20");
  const [newPromoExpiresAt, setNewPromoExpiresAt] = useState("");

  const [sortKey, setSortKey] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  // Guard: redirect non-admins
  useEffect(() => {
    if (!loading && (!user || !user.isSiteAdmin)) {
      navigate("/home", { replace: true });
    }
  }, [user, loading, navigate]);

  // Fetch data
  useEffect(() => {
    if (!user?.isSiteAdmin) return;
    let cancelled = false;

    async function load() {
      try {
        const [summaryRes, agenciesRes, promoCodesRes] = await Promise.all([
          apiJson<SummaryData>("/api/admin/dashboard/summary"),
          apiJson<{ agencies: AgencyRow[] }>("/api/admin/dashboard/agencies"),
          apiJson<{ promoCodes: PromoCodeRow[] }>("/api/admin/dashboard/promo-codes"),
        ]);
        if (cancelled) return;
        setSummary(summaryRes);
        setAgencies(agenciesRes.agencies);
        setPromoCodes(promoCodesRes.promoCodes);
      } catch (err: any) {
        if (cancelled) return;
        if (err?.status === 403) {
          navigate("/home", { replace: true });
          return;
        }
        setError(err.message || "Failed to load admin data");
      } finally {
        if (!cancelled) setLoadingData(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user, navigate]);

  async function refreshPromoCodes() {
    const data = await apiJson<{ promoCodes: PromoCodeRow[] }>("/api/admin/dashboard/promo-codes");
    setPromoCodes(data.promoCodes);
  }

  async function handleCreatePromoCode(e: React.FormEvent) {
    e.preventDefault();
    setCreatingPromo(true);
    try {
      await apiJson<{ promoCode: PromoCodeRow }>("/api/admin/dashboard/promo-codes", {
        method: "POST",
        body: JSON.stringify({
          code: newPromoCode.trim(),
          creditsGranted: Number(newPromoCredits),
          trialDays: Number(newPromoDays),
          maxRedemptions: newPromoMaxRedemptions.trim() ? Number(newPromoMaxRedemptions) : undefined,
          expiresAt: newPromoExpiresAt || undefined,
        }),
      });

      setNewPromoCode("");
      setNewPromoCredits("75");
      setNewPromoDays("30");
      setNewPromoMaxRedemptions("20");
      setNewPromoExpiresAt("");
      await refreshPromoCodes();
      toast({ title: "Promo code created", description: "The new promo code is now available." });
    } catch (err: any) {
      toast({
        title: "Create failed",
        description: err?.message || "Unable to create promo code",
        variant: "destructive",
      });
    } finally {
      setCreatingPromo(false);
    }
  }

  async function handleTogglePromoCode(promoCode: PromoCodeRow) {
    setPromoBusyId(promoCode.id);
    try {
      await apiJson<{ promoCode: PromoCodeRow }>(`/api/admin/dashboard/promo-codes/${promoCode.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !promoCode.isActive }),
      });
      await refreshPromoCodes();
      toast({
        title: promoCode.isActive ? "Promo code disabled" : "Promo code enabled",
        description: `${promoCode.code} has been ${promoCode.isActive ? "disabled" : "enabled"}.`,
      });
    } catch (err: any) {
      toast({
        title: "Update failed",
        description: err?.message || "Unable to update promo code",
        variant: "destructive",
      });
    } finally {
      setPromoBusyId(null);
    }
  }

  // Sort
  const sorted = useMemo(() => {
    const copy = [...agencies];
    copy.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "string" && typeof bv === "string") {
        return sortDir === "asc" ? av.localeCompare(bv) : bv.localeCompare(av);
      }
      if (typeof av === "number" && typeof bv === "number") {
        return sortDir === "asc" ? av - bv : bv - av;
      }
      if (typeof av === "boolean" && typeof bv === "boolean") {
        return sortDir === "asc" ? (av ? 1 : 0) - (bv ? 1 : 0) : (bv ? 1 : 0) - (av ? 1 : 0);
      }
      return 0;
    });
    return copy;
  }, [agencies, sortKey, sortDir]);

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return "";
    return sortDir === "asc" ? " ↑" : " ↓";
  }

  async function openDetail(agencyId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetail(null);
    setDeleteCheck(null);
    setDeleteConfirm("");
    apiJson<any>(`/api/admin/dashboard/agencies/${encodeURIComponent(agencyId)}/delete-check`)
      .then((c) => setDeleteCheck({ ok: !!c?.ok, reasons: c?.reasons || [], users: c?.users || [] }))
      .catch(() => setDeleteCheck({ ok: false, reasons: ["couldn't check this agency"], users: [] }));
    try {
      const data = await apiJson<AgencyDetail>(`/api/admin/dashboard/agencies/${encodeURIComponent(agencyId)}`);
      setDetail(data);
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }

  const emailsMatch = newEmail.trim().length > 0 && newEmail.trim().toLowerCase() === confirmEmail.trim().toLowerCase();

  async function handleChangeEmail() {
    if (!emailTarget || !detail || !emailsMatch) return;
    setAccountBusy(true);
    try {
      const res: any = await apiJson(`/api/admin/dashboard/users/${encodeURIComponent(emailTarget.id)}/change-email`, {
        method: "POST",
        body: JSON.stringify({ newEmail: newEmail.trim() }),
      });
      toast({
        title: "Login email changed",
        description: `${res.oldEmail} → ${res.newEmail}. They've been logged out everywhere. Ask the new person to use "Forgot password" with ${res.newEmail}${res.billingEmailUpdated ? " (billing email updated too)" : ""}. Also update the customer's email in Stripe.`,
      });
      setEmailTarget(null);
      await openDetail(detail.agencyId);
    } catch (err) {
      toast({ title: "Couldn't change the email", description: apiErrorMessage(err, "Please try again."), variant: "destructive" });
    } finally {
      setAccountBusy(false);
    }
  }

  // Re-read the agency's Stripe subscription and apply its plan and monthly
  // credits here (for upgrades done in Stripe that never reached the app).
  async function handleSyncStripe() {
    if (!detail) return;
    setAccountBusy(true);
    try {
      const r: any = await apiJson(`/api/admin/dashboard/agencies/${encodeURIComponent(detail.agencyId)}/sync-stripe`, {
        method: "POST",
      });
      toast({
        title: "Synced from Stripe",
        description: `${detail.agencyName}: ${r?.planBefore || "none"} \u2192 ${r?.planAfter} (${r?.monthlyCredits} credits a month)` +
          (r?.proration ? `. Upgraded with ${Math.round(r.proration.shareOfPeriodLeft * 100)}% of the period left: ${r.proration.periodLimit} plan credits this period` : "") +
          (r?.credits ? `. ${r.credits.includedUsed} of ${r.credits.includedLimit} used this period, ${r.credits.totalRemaining} credits left.` : "."),
      });
      await openDetail(detail.agencyId);
    } catch (err) {
      toast({ title: "Couldn't sync from Stripe", description: apiErrorMessage(err, "Please try again."), variant: "destructive" });
    } finally {
      setAccountBusy(false);
    }
  }

  async function handleDeleteAgency() {
    if (!detail) return;
    setAccountBusy(true);
    try {
      const r: any = await apiJson(`/api/admin/dashboard/agencies/${encodeURIComponent(detail.agencyId)}/delete`, {
        method: "POST",
        body: JSON.stringify({ confirmName: deleteConfirm }),
      });
      toast({ title: "Agency deleted", description: `${detail.agencyName} and ${r?.usersDeleted ?? 0} user account(s) were removed.` });
      const gone = detail.agencyId;
      setAgencies((prev) => prev.filter((a: any) => a.agencyId !== gone));
      setDetailOpen(false);
      setDetail(null);
    } catch (err) {
      toast({ title: "Couldn't delete the agency", description: apiErrorMessage(err, "Please try again."), variant: "destructive" });
    } finally {
      setAccountBusy(false);
    }
  }

  async function handleMakeOwner(u: { id: string; email: string }) {
    if (!detail) return;
    if (!window.confirm(`Make ${u.email} the owner of ${detail.agencyName}? The current owner becomes an admin.`)) return;
    setAccountBusy(true);
    try {
      await apiJson(`/api/admin/dashboard/agencies/${encodeURIComponent(detail.agencyId)}/transfer-ownership`, {
        method: "POST",
        body: JSON.stringify({ userId: u.id }),
      });
      toast({ title: "Ownership transferred", description: `${u.email} is now the owner of ${detail.agencyName}.` });
      await openDetail(detail.agencyId);
    } catch (err) {
      toast({ title: "Couldn't transfer ownership", description: apiErrorMessage(err, "Please try again."), variant: "destructive" });
    } finally {
      setAccountBusy(false);
    }
  }

  if (loading || loadingData) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-3">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900 mx-auto" />
          <p className="text-sm text-muted-foreground">Loading admin dashboard…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-8 text-center">
        <p className="text-destructive">{error}</p>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-[1400px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Admin Dashboard</h1>
        <Button variant="outline" onClick={() => navigate("/admin/review")}>Image review</Button>
      </div>

      {/* Summary Cards */}
      {summary && (
        <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
          <SummaryCard title="Total Agencies" value={summary.totalAgencies} />
          <SummaryCard title="Active Subscriptions" value={summary.activeSubscriptions} />
          <SummaryCard title="Active Trials" value={summary.trialUsers} />
          <SummaryCard title="Images (30d)" value={summary.imagesLast30Days} />
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Promo Codes</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <form className="grid gap-3 md:grid-cols-5" onSubmit={handleCreatePromoCode}>
            <Input
              value={newPromoCode}
              onChange={(e) => setNewPromoCode(e.target.value)}
              placeholder="Code"
              disabled={creatingPromo}
            />
            <Input
              type="number"
              min="1"
              value={newPromoCredits}
              onChange={(e) => setNewPromoCredits(e.target.value)}
              placeholder="Credits"
              disabled={creatingPromo}
            />
            <Input
              type="number"
              min="1"
              value={newPromoDays}
              onChange={(e) => setNewPromoDays(e.target.value)}
              placeholder="Trial days"
              disabled={creatingPromo}
            />
            <Input
              type="number"
              min="1"
              value={newPromoMaxRedemptions}
              onChange={(e) => setNewPromoMaxRedemptions(e.target.value)}
              placeholder="Max redemptions"
              disabled={creatingPromo}
            />
            <div className="flex gap-3">
              <Input
                type="date"
                value={newPromoExpiresAt}
                onChange={(e) => setNewPromoExpiresAt(e.target.value)}
                disabled={creatingPromo}
              />
              <Button type="submit" disabled={creatingPromo}>
                {creatingPromo ? "Creating..." : "Create"}
              </Button>
            </div>
          </form>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Credits</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Redemptions</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="w-[120px]">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {promoCodes.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-6">
                    No promo codes found
                  </TableCell>
                </TableRow>
              )}
              {promoCodes.map((promoCode) => (
                <TableRow key={promoCode.id}>
                  <TableCell className="font-medium">{promoCode.code}</TableCell>
                  <TableCell>
                    <Badge variant={promoCode.isActive ? "default" : "outline"}>
                      {promoCode.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell>{promoCode.creditsGranted}</TableCell>
                  <TableCell>{promoCode.trialDays}</TableCell>
                  <TableCell>
                    {promoCode.redemptionsCount}
                    {promoCode.maxRedemptions ? ` / ${promoCode.maxRedemptions}` : ""}
                  </TableCell>
                  <TableCell>{fmtDate(promoCode.expiresAt)}</TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={promoBusyId === promoCode.id}
                      onClick={() => handleTogglePromoCode(promoCode)}
                    >
                      {promoBusyId === promoCode.id
                        ? "Saving..."
                        : promoCode.isActive
                        ? "Disable"
                        : "Enable"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Agency Table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Agencies</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead k="agencyName" label="Agency" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="planTier" label="Plan" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="subscriptionStatus" label="Status" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="seats" label="Seats" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="usedThisMonth" label="Used / Incl." sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="remainingThisMonth" label="Remaining" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="trialRemaining" label="Trial Rem." sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="addonBalance" label="Extra" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <SortableHead k="lastActiveAt" label="Last Active" sortKey={sortKey} sortDir={sortDir} toggle={toggleSort} />
                <TableHead className="w-[100px]">Flags</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.length === 0 && (
                <TableRow>
                  <TableCell colSpan={10} className="text-center text-muted-foreground py-8">
                    No agencies found
                  </TableCell>
                </TableRow>
              )}
              {sorted.map((a) => (
                <TableRow
                  key={a.agencyId}
                  className={cn(
                    "cursor-pointer",
                    a.isInactive && "opacity-60"
                  )}
                  onClick={() => openDetail(a.agencyId)}
                >
                  <TableCell className="font-medium max-w-[200px] truncate">{a.agencyName || a.agencyId}</TableCell>
                  <TableCell>{a.planTier || "—"}</TableCell>
                  <TableCell>
                    <Badge className={cn("text-xs", statusColor(a.subscriptionStatus))} variant="outline">
                      {a.subscriptionStatus}
                    </Badge>
                  </TableCell>
                  <TableCell>{a.seats}</TableCell>
                  <TableCell>
                    {a.usedThisMonth} / {a.monthlyIncluded || "∞"}
                  </TableCell>
                  <TableCell>{a.remainingThisMonth}</TableCell>
                  <TableCell>{a.trialRemaining || "—"}</TableCell>
                  <TableCell>{a.addonBalance || "—"}</TableCell>
                  <TableCell className="text-xs">{fmtRelative(a.lastActiveAt)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {a.isNearLimit && (
                        <Badge className="bg-orange-100 text-orange-800 text-[10px]" variant="outline">
                          Near Limit
                        </Badge>
                      )}
                      {a.isInactive && (
                        <Badge className="bg-gray-100 text-gray-600 text-[10px]" variant="outline">
                          Inactive
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Detail Drawer */}
      <Dialog open={!!emailTarget} onOpenChange={(open) => { if (!open && !accountBusy) setEmailTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change login email</DialogTitle>
            <DialogDescription>
              For when the person who used this login has left. The account keeps its agency, role, photos and credits.
            </DialogDescription>
          </DialogHeader>
          {emailTarget && (
            <div className="space-y-3 text-sm">
              <div className="rounded-md bg-muted p-3">
                <div><span className="text-muted-foreground">Current email:</span> {emailTarget.email}</div>
                <div><span className="text-muted-foreground">Role:</span> {emailTarget.role}{detail ? ` · ${detail.agencyName}` : ""}</div>
              </div>
              <Input type="email" placeholder="New email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} data-testid="admin-new-email" />
              <Input type="email" placeholder="Type the new email again" value={confirmEmail} onChange={(e) => setConfirmEmail(e.target.value)} data-testid="admin-confirm-email" />
              {confirmEmail.length > 0 && !emailsMatch && <p className="text-xs text-red-600">The two emails don't match.</p>}
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>The current person is logged out everywhere and can no longer sign in (password replaced, Google unlinked).</li>
                <li>The new person sets their own password with "Forgot password" on the login page.</li>
                <li>Update the customer's email in Stripe too, so invoices go to the new address.</li>
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEmailTarget(null)} disabled={accountBusy}>Cancel</Button>
            <Button onClick={handleChangeEmail} disabled={!emailsMatch || accountBusy} data-testid="admin-change-email-confirm">
              {accountBusy ? "Changing..." : "Change email"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{detail?.agencyName || "Agency Detail"}</SheetTitle>
            <SheetDescription>{detail?.agencyId}</SheetDescription>
          </SheetHeader>

          {detailLoading && (
            <div className="py-12 text-center text-muted-foreground">Loading…</div>
          )}

          {!detailLoading && detail && (
            <div className="mt-6 space-y-6">
              {/* Overview */}
              <Section title="Overview">
                <DL label="Plan" value={detail.planTier || "—"} />
                <DL label="Status" value={detail.subscriptionStatus} />
                <DL label="Seats" value={detail.seats} />
                <DL label="Created" value={fmtDate(detail.createdAt)} />
              </Section>

              {/* Credits, as the app charges them */}
              {detail.credits && (
                <Section title="Credits (this billing period)">
                  <DL
                    label="Period"
                    value={
                      detail.credits.periodKey.length === 10
                        ? `From ${fmtDate(detail.credits.periodKey)}`
                        : `Calendar month ${detail.credits.periodKey} (billing dates unknown)`
                    }
                  />
                  <DL label="Plan credits used" value={`${detail.credits.includedUsed} of ${detail.credits.includedLimit}`} />
                  <DL label="Plan credits left" value={detail.credits.includedRemaining} />
                  <DL label="Extra pack credits left" value={detail.credits.packCreditsRemaining + detail.credits.listingPackCredits} />
                  <DL label="Total credits left" value={detail.credits.totalRemaining} />
                </Section>
              )}

              {/* Usage */}
              <Section title="Usage">
                <DL label="This Period" value={detail.usage.imagesThisMonth} />
                <DL label="Lifetime" value={detail.usage.totalImagesProcessed} />
                <DL label="Retries" value={detail.usage.retryCount} />
                <DL label="Edits" value={detail.usage.editCount} />
              </Section>

              {/* Billing */}
              <Section title="Billing">
                <DL label="Plan Tier" value={detail.planTier || "—"} />
                <DL label="Stripe Customer" value={detail.stripeCustomerId || "—"} />
                <DL label="Period Start" value={fmtDate(detail.currentPeriodStart)} />
                <DL label="Period End" value={fmtDate(detail.currentPeriodEnd)} />
                <DL label="Trial Remaining" value={detail.trialRemaining} />
                <DL label="Extra Credits Left" value={detail.addonBalance} />
                <div className="pt-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleSyncStripe}
                    disabled={accountBusy || !detail.stripeCustomerId}
                    data-testid="admin-sync-stripe"
                  >
                    {accountBusy ? "Syncing..." : "Sync from Stripe"}
                  </Button>
                </div>
              </Section>

              {/* Users */}
              <Section title="Users">
                {detail.users.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No users</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Email</TableHead>
                        <TableHead>Role</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detail.users.map((u) => (
                        <TableRow key={u.id}>
                          <TableCell className="text-xs">{u.email}</TableCell>
                          <TableCell className="text-xs">{u.role}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2 text-xs"
                                disabled={accountBusy}
                                onClick={() => { setEmailTarget(u); setNewEmail(""); setConfirmEmail(""); }}
                                data-testid={`admin-change-email-${u.id}`}
                              >
                                Change login email
                              </Button>
                              {u.role !== "owner" && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-xs"
                                  disabled={accountBusy}
                                  onClick={() => handleMakeOwner(u)}
                                  data-testid={`admin-make-owner-${u.id}`}
                                >
                                  Make owner
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Section>

              {/* Delete a junk agency (only one that has never been used) */}
              <Section title="Delete agency">
                {!deleteCheck ? (
                  <p className="text-sm text-muted-foreground">Checking whether this agency can be deleted…</p>
                ) : !deleteCheck.ok ? (
                  <p className="text-sm text-muted-foreground" data-testid="admin-delete-blocked">
                    Can't be deleted: {deleteCheck.reasons.join("; ")}. Only agencies that have never been used can be deleted.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm text-muted-foreground">
                      This agency has never been used. Deleting it removes the agency and its {deleteCheck.users.length} user account(s)
                      {deleteCheck.users.length ? ` (${deleteCheck.users.map((u) => u.email).join(", ")})` : ""}. This can't be undone.
                    </p>
                    <Input
                      value={deleteConfirm}
                      onChange={(e) => setDeleteConfirm(e.target.value)}
                      placeholder={`Type "${detail.agencyName}" to confirm`}
                      disabled={accountBusy}
                      data-testid="admin-delete-confirm"
                    />
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={handleDeleteAgency}
                      disabled={accountBusy || deleteConfirm.trim() !== detail.agencyName.trim()}
                      data-testid="admin-delete-agency"
                    >
                      {accountBusy ? "Deleting..." : "Delete agency"}
                    </Button>
                  </div>
                )}
              </Section>
            </div>
          )}

          {!detailLoading && !detail && (
            <div className="py-12 text-center text-muted-foreground">Failed to load details</div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/* ── Sub-components ────────────────────────────────────── */

function SummaryCard({ title, value }: { title: string; value: number }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value.toLocaleString()}</div>
      </CardContent>
    </Card>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-2">{title}</h3>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function DL({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium">{String(value)}</span>
    </div>
  );
}

function SortableHead({
  k,
  label,
  sortKey,
  sortDir,
  toggle,
}: {
  k: SortKey;
  label: string;
  sortKey: SortKey;
  sortDir: SortDir;
  toggle: (key: SortKey) => void;
}) {
  return (
    <TableHead
      className="cursor-pointer select-none whitespace-nowrap"
      onClick={() => toggle(k)}
    >
      {label}
      {sortKey === k ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
    </TableHead>
  );
}

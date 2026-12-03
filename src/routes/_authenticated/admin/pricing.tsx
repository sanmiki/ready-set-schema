import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Confirm, PageTitle, Pill, StateBox, inputCls } from "@/components/admin/AdminUi";
import { Button } from "@/components/ui/button";
import {
  adminMonetization, adminMonetizationStats, adminSaveCampaign, adminUpdateMonetization, type AdminMonetization,
} from "@/lib/monetization.functions";
import { formatTetri } from "@/lib/pricing";

export const Route = createFileRoute("/_authenticated/admin/pricing")({ component: PricingPage });

const PRICE_FIELDS = [
  ["vip", "VIP · დღე"], ["vip_plus", "VIP+ · დღე"], ["super_vip", "SUPER VIP · დღე"],
  ["highlight", "ფერის გამოკვეთა · დღე"], ["bump", "ავტომატური აწევა · ჯერზე"],
] as const;
const toTetri = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);
const toGel = (t: number) => (t / 100).toFixed(2);
const TZ = "Asia/Tbilisi";
const fmt = (iso: string) => new Date(iso).toLocaleString("ka-GE", { timeZone: TZ });
// datetime-local values are entered as Tbilisi time (UTC+4, no DST).
const fromLocal = (v: string) => new Date(`${v}:00+04:00`).toISOString();
const toLocal = (iso: string) => new Date(new Date(iso).getTime() + 4 * 3600_000).toISOString().slice(0, 16);

function PricingPage() {
  const q = useQuery({ queryKey: ["admin", "monetization"], queryFn: () => adminMonetization() });
  if (q.isLoading) return <StateBox state="loading" />;
  if (q.isError || !q.data) return <StateBox state="error" onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-8">
      <PageTitle title="ფასები და მონეტიზაცია" hint="ყველა თანხა ინახება თეთრებში. ცვლილება არ ეხება დასრულებულ შესყიდვებს ან უკვე შეძენილ პაკეტებს და აუდიტში იწერება." />
      <PricingForm data={q.data} />
      <Campaigns data={q.data} />
      <Analytics />
    </div>
  );
}

function PricingForm({ data }: { data: AdminMonetization }) {
  const qc = useQueryClient();
  const [fee, setFee] = useState(toGel(data.settings.listing_fee_tetri));
  const [firstFree, setFirstFree] = useState(data.settings.first_listing_free);
  const [topups, setTopups] = useState(data.settings.topup_amounts_tetri.map(toGel).join(", "));
  const [packages, setPackages] = useState(data.packages.map((p) => ({ code: p.code, credits: String(p.credits), price: toGel(p.tetri), active: p.active })));
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(PRICE_FIELDS.map(([c]) => [c, toGel(data.prices[c] ?? 0)])));
  useEffect(() => { setFee(toGel(data.settings.listing_fee_tetri)); }, [data.settings.listing_fee_tetri]);

  const save = useMutation({
    mutationFn: () => adminUpdateMonetization({ data: {
      fee: toTetri(fee), firstFree,
      topups: topups.split(",").map((t) => toTetri(t.trim())).filter((t) => t > 0),
      packages: packages.map((p) => ({ code: p.code, credits: Number(p.credits), tetri: toTetri(p.price), active: p.active })),
      prices: Object.fromEntries(Object.entries(prices).map(([k, v]) => [k, toTetri(v)])),
    } }),
    onSuccess: (r) => { if (r.ok) toast.success("ფასები შენახულია"); else toast.error(r.message); void qc.invalidateQueries(); },
    onError: () => toast.error("შეამოწმეთ მნიშვნელობები."),
  });

  return (
    <section className="surface space-y-6 p-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm"><span className="text-muted-foreground">სტანდარტული განცხადების ფასი (₾)</span>
          <input className={`${inputCls} mt-1 w-full`} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></label>
        <label className="flex items-center gap-2 self-end text-sm">
          <input type="checkbox" checked={firstFree} onChange={(e) => setFirstFree(e.target.checked)} className="h-4 w-4 accent-primary" />
          პირველი განცხადება უფასოა
        </label>
      </div>
      <div>
        <h3 className="text-sm font-semibold">განცხადებების პაკეტები</h3>
        <div className="mt-3 space-y-3">
          {packages.map((p, i) => (
            <div key={p.code} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-4">
              <label className="text-sm"><span className="text-muted-foreground">რაოდენობა</span>
                <input className={`${inputCls} mt-1 w-full`} inputMode="numeric" value={p.credits} onChange={(e) => setPackages((l) => l.map((x, j) => j === i ? { ...x, credits: e.target.value } : x))} /></label>
              <label className="text-sm"><span className="text-muted-foreground">ფასი (₾)</span>
                <input className={`${inputCls} mt-1 w-full`} inputMode="decimal" value={p.price} onChange={(e) => setPackages((l) => l.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} /></label>
              <label className="flex h-10 items-center gap-2 text-sm">
                <input type="checkbox" checked={p.active} onChange={(e) => setPackages((l) => l.map((x, j) => j === i ? { ...x, active: e.target.checked } : x))} className="h-4 w-4 accent-primary" />
                ხელმისაწვდომია
              </label>
              <span className="text-xs text-muted-foreground">{p.code}</span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <h3 className="text-sm font-semibold">პრომო ფასები (₾)</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {PRICE_FIELDS.map(([c, l]) => (
            <label key={c} className="text-sm"><span className="text-muted-foreground">{l}</span>
              <input className={`${inputCls} mt-1 w-full`} inputMode="decimal" value={prices[c] ?? ""} onChange={(e) => setPrices((x) => ({ ...x, [c]: e.target.value }))} /></label>
          ))}
        </div>
      </div>
      <label className="block text-sm"><span className="text-muted-foreground">ბალანსის შევსების შემოთავაზებული თანხები (₾, მძიმით)</span>
        <input className={`${inputCls} mt-1 w-full`} value={topups} onChange={(e) => setTopups(e.target.value)} /></label>
      <Confirm title="ფასების შენახვა?" description="ახალი ფასები ამოქმედდება მხოლოდ მომდევნო შესყიდვებზე. ცვლილება აუდიტში ჩაიწერება." action="შენახვა"
        onConfirm={() => save.mutate()} trigger={<Button className="rounded-full px-8" disabled={save.isPending}>შენახვა</Button>} />
    </section>
  );
}

type CampaignDraft = { id: string | null; title: string; description: string; starts: string; ends: string; active: boolean; limit: string; banner: boolean };
const blankCampaign = (): CampaignDraft => {
  const now = new Date();
  return { id: null, title: "განათავსე განცხადებები უფასოდ!", description: "MEORADI-ის გახსნის სპეციალური შეთავაზება — განათავსე შენი ტანსაცმელი უფასოდ და იპოვე ახალი მყიდველები.",
    starts: toLocal(now.toISOString()), ends: toLocal(new Date(now.getTime() + 30 * 86400_000).toISOString()), active: false, limit: "", banner: true };
};

function Campaigns({ data }: { data: AdminMonetization }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<CampaignDraft | null>(null);
  const now = new Date(data.server_now);
  const save = useMutation({
    mutationFn: (d: CampaignDraft) => adminSaveCampaign({ data: {
      id: d.id, title: d.title, description: d.description, startsAt: fromLocal(d.starts), endsAt: fromLocal(d.ends),
      active: d.active, perUserLimit: d.limit ? Number(d.limit) : null, showBanner: d.banner,
    } }),
    onSuccess: (r) => { if (r.ok) { toast.success("კამპანია შენახულია"); setDraft(null); } else toast.error(r.message); void qc.invalidateQueries(); },
    onError: () => toast.error("შეამოწმეთ ველები."),
  });

  return (
    <section className="surface space-y-4 p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">უფასო განთავსების კამპანიები</h2>
        <Button variant="outline" className="rounded-full" onClick={() => setDraft(blankCampaign())}>ახალი კამპანია</Button>
      </div>
      <p className="text-xs text-muted-foreground">დრო მითითებულია თბილისის დროით. კამპანია ავტომატურად არ იწყება — ჩართეთ „აქტიური“.</p>
      {data.campaigns.length === 0 && <p className="text-sm text-muted-foreground">კამპანია ჯერ არ შექმნილა.</p>}
      <ul className="divide-y divide-border">
        {data.campaigns.map((c) => {
          const running = c.active && new Date(c.starts_at) <= now && new Date(c.ends_at) > now;
          return (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <span>
                <strong>{c.title}</strong> {running ? <Pill tone="sage">მიმდინარე</Pill> : c.active ? <Pill>დაგეგმილი / დასრულებული</Pill> : <Pill tone="warn">გამორთული</Pill>}
                <span className="block text-xs text-muted-foreground">{fmt(c.starts_at)} — {fmt(c.ends_at)}{c.per_user_limit ? ` · ლიმიტი: ${c.per_user_limit}` : ""}{c.show_banner ? " · ბანერი" : ""}</span>
              </span>
              <Button variant="outline" size="sm" className="rounded-full" onClick={() => setDraft({ id: c.id, title: c.title, description: c.description, starts: toLocal(c.starts_at), ends: toLocal(c.ends_at), active: c.active, limit: c.per_user_limit ? String(c.per_user_limit) : "", banner: c.show_banner })}>რედაქტირება</Button>
            </li>
          );
        })}
      </ul>
      {draft && (
        <div className="space-y-3 rounded-2xl border border-border p-4">
          <label className="block text-sm"><span className="text-muted-foreground">სათაური</span>
            <input className={`${inputCls} mt-1 w-full`} value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label className="block text-sm"><span className="text-muted-foreground">აღწერა</span>
            <textarea className={`${inputCls} mt-1 h-20 w-full py-2`} value={draft.description} maxLength={500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm"><span className="text-muted-foreground">დაწყება</span>
              <input type="datetime-local" className={`${inputCls} mt-1 w-full`} value={draft.starts} onChange={(e) => setDraft({ ...draft, starts: e.target.value })} /></label>
            <label className="text-sm"><span className="text-muted-foreground">დასრულება</span>
              <input type="datetime-local" className={`${inputCls} mt-1 w-full`} value={draft.ends} onChange={(e) => setDraft({ ...draft, ends: e.target.value })} /></label>
            <label className="text-sm"><span className="text-muted-foreground">ლიმიტი მომხმარებელზე (არასავალდ.)</span>
              <input inputMode="numeric" className={`${inputCls} mt-1 w-full`} value={draft.limit} onChange={(e) => setDraft({ ...draft, limit: e.target.value.replace(/\D/g, "") })} /></label>
          </div>
          <div className="flex flex-wrap gap-5 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />აქტიური</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-primary" checked={draft.banner} onChange={(e) => setDraft({ ...draft, banner: e.target.checked })} />მთავარ გვერდზე ბანერი</label>
          </div>
          <div className="flex gap-2">
            <Confirm title="კამპანიის შენახვა?" description="აქტიური კამპანიის დროს სტანდარტული განცხადება უფასოა. ცვლილება აუდიტში ჩაიწერება." action="შენახვა"
              onConfirm={() => save.mutate(draft)} trigger={<Button className="rounded-full" disabled={save.isPending}>შენახვა</Button>} />
            <Button variant="ghost" className="rounded-full" onClick={() => setDraft(null)}>გაუქმება</Button>
          </div>
        </div>
      )}
    </section>
  );
}

const RANGES = [["today", "დღეს"], ["7", "7 დღე"], ["30", "30 დღე"], ["90", "90 დღე"], ["custom", "პერიოდი"]] as const;

function Analytics() {
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("30");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [sandbox, setSandbox] = useState(false);
  const window = useMemo(() => {
    const end = new Date(Date.now() + 60_000);
    if (range === "custom") {
      if (!from || !to) return null;
      return { from: new Date(`${from}T00:00:00+04:00`).toISOString(), to: new Date(`${to}T23:59:59+04:00`).toISOString() };
    }
    if (range === "today") {
      const tbilisi = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
      return { from: new Date(`${tbilisi}T00:00:00+04:00`).toISOString(), to: end.toISOString() };
    }
    return { from: new Date(Date.now() - Number(range) * 86400_000).toISOString(), to: end.toISOString() };
  }, [range, from, to]);
  const q = useQuery({
    queryKey: ["admin", "monetization-stats", window?.from.slice(0, 13), window?.to.slice(0, 13), sandbox],
    queryFn: () => adminMonetizationStats({ data: { from: window!.from, to: window!.to, includeSandbox: sandbox } }),
    enabled: !!window,
  });
  const s = q.data;
  const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");
  const n = (k: string) => s?.[k] ?? 0;
  const groups: [string, [string, string][]][] = s ? [
    ["გამოქვეყნება", [["სულ გამოქვეყნებული", String(n("published_total"))], ["უფასო (პირველი)", String(n("published_free"))], ["ფასიანი სტანდარტული", String(n("published_paid"))], ["კამპანიით", String(n("published_campaign"))], ["პაკეტით", String(n("published_credit"))], ["გამოქვეყნების კონვერსია", pct(n("drafts_published"), n("drafts_created"))], ["განმეორებითი გამყიდველები", String(n("returning_sellers"))], ["პრომოს კონვერსია", pct(n("promoted_published"), n("published_total"))]]],
    ["პაკეტები", [["შეძენილი პაკეტები", String(n("package_purchases"))], ["შეძენილი განცხადებები", String(n("credits_purchased"))], ["გამოყენებული", String(n("credits_consumed"))], ["დარჩენილი (სულ)", String(n("credits_remaining"))]]],
    ["მიღებული თანხა (ბარათით)", [["სულ მიღებული", formatTetri(n("cash_received_tetri"))], ["მათ შორის ბალანსის შევსება", formatTetri(n("cash_topups_tetri"))], ["დაბრუნებული", formatTetri(n("refunds_tetri"))], ["დაბრუნებების რაოდენობა", String(n("refunded_count"))]]],
    ["მომსახურების შემოსავალი", [["სტანდარტული განცხადებები", formatTetri(n("revenue_listing_tetri"))], ["პაკეტები", formatTetri(n("revenue_package_tetri"))], ["VIP", formatTetri(n("revenue_vip_tetri"))], ["VIP+", formatTetri(n("revenue_vip_plus_tetri"))], ["SUPER VIP", formatTetri(n("revenue_super_vip_tetri"))], ["დამატებითი (გამოკვეთა/აწევა)", formatTetri(n("revenue_extras_tetri"))], ["გამოუყენებელი ბალანსი (ვალდებულება)", formatTetri(n("unused_balance_tetri"))]]],
    ["გადახდები", [["წარმატებული", String(n("payments_paid"))], ["წარუმატებელი", String(n("payments_failed"))], ["გაუქმებული", String(n("payments_canceled"))], ["წარმატების მაჩვენებელი", pct(n("payments_paid"), n("payments_paid") + n("payments_failed") + n("payments_canceled"))]]],
  ] : [];

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">ფინანსური ანალიტიკა</h2>
      <div className="flex flex-wrap items-center gap-2">
        {RANGES.map(([k, l]) => (
          <Button key={k} size="sm" variant={range === k ? "default" : "outline"} className="rounded-full" onClick={() => setRange(k)}>{l}</Button>
        ))}
        {range === "custom" && (
          <>
            <input type="date" aria-label="დან" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
            <input type="date" aria-label="მდე" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
        <label className="ml-auto flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-primary" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
          სატესტო გადახდების ჩართვა
        </label>
      </div>
      <p className="text-xs text-muted-foreground">შემოსავალი ითვლება ერთხელ: ბალანსის შევსება — მიღებული თანხაა, შემოსავალი კი ბალანსიდან ჩამოჭრისას; პაკეტი — შესყიდვისას, მისი გამოყენება ხელახლა არ ითვლება. ნაგულისხმევად სატესტო (sandbox) გადახდები და სატესტო ანგარიშები გამორიცხულია.</p>
      {q.isLoading && <StateBox state="loading" />}
      {q.isError && <StateBox state="error" onRetry={() => void q.refetch()} />}
      <div className="grid gap-4 md:grid-cols-2">
        {groups.map(([title, rows]) => (
          <div key={title} className="surface p-5">
            <h3 className="text-sm font-semibold">{title}</h3>
            <dl className="mt-3 space-y-1.5 text-sm">
              {rows.map(([l, v]) => <div key={l} className="flex justify-between gap-3"><dt className="text-muted-foreground">{l}</dt><dd className="font-medium">{v}</dd></div>)}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Layers, Wallet } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { LegalConsent } from "@/components/site/LegalConsent";
import { Button } from "@/components/ui/button";
import { useSession } from "@/hooks/useSession";
import { startWalletPayment } from "@/lib/monetization.functions";
import { formatTetri, packageSavingsPercent, perListingTetri, PUBLICATION_METHOD_LABEL } from "@/lib/pricing";
import { myMonetizationQuery, myWalletQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/wallet")({
  head: () => ({
    meta: [
      { title: "ბალანსი და პაკეტები · MEORADI" },
      { name: "description", content: "MEORADI-ის ბალანსი, განცხადებების პაკეტები და ტრანზაქციების ისტორია." },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "ბალანსი და პაკეტები · MEORADI" },
      { property: "og:description", content: "დაზოგე თანხა და განათავსე მეტი განცხადება MEORADI-ზე." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: WalletPage,
});

const KIND_LABEL = { topup: "ბალანსის შევსება", listing_charge: "განცხადების საფასური", promotion_charge: "პრომო სერვისი", refund: "დაბრუნება" } as const;
const newKey = () => crypto.randomUUID();

function WalletPage() {
  const { user } = useSession();
  const wallet = useQuery(myWalletQuery(user?.id ?? null));
  const mon = useQuery(myMonetizationQuery(user?.id ?? null));
  const start = useServerFn(startWalletPayment);
  const [selected, setSelected] = useState<{ service: "package"; code: string; tetri: number } | { service: "topup"; tetri: number } | null>(null);
  const [custom, setCustom] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [key, setKey] = useState(newKey);
  const [busy, setBusy] = useState(false);

  function choose(next: typeof selected) { setSelected(next); setAccepted(false); setKey(newKey()); }

  async function pay() {
    if (!selected || !accepted) return;
    setBusy(true);
    try {
      const r = await start({ data: selected.service === "package"
        ? { service: "package", packageCode: selected.code, legalConsent: { accepted: true, key } }
        : { service: "topup", amountTetri: selected.tetri, legalConsent: { accepted: true, key } } });
      if (r.ok) { window.location.assign(r.url); return; }
      toast.error(r.message);
    } finally { setBusy(false); }
  }

  const customTetri = Math.round(Number(custom.replace(",", ".")) * 100);
  const customValid = Number.isFinite(customTetri) && customTetri >= 100 && customTetri <= 50000;

  return (
    <div className="container-page max-w-4xl py-10">
      <h1 className="text-3xl">ბალანსი და პაკეტები</h1>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <section className="surface p-6">
          <div className="flex items-center gap-3 text-muted-foreground">
            <Wallet className="h-5 w-5" aria-hidden />
            <span className="text-sm">ფულადი ბალანსი</span>
          </div>
          <p className="mt-2 text-4xl font-semibold">{wallet.data ? formatTetri(wallet.data.balance) : wallet.isError ? "—" : "…"}</p>
        </section>
        <section className="surface p-6">
          <div className="flex items-center gap-3 text-muted-foreground">
            <Layers className="h-5 w-5" aria-hidden />
            <span className="text-sm">განცხადებების პაკეტი</span>
          </div>
          <p className="mt-2 text-4xl font-semibold">დარჩენილი განცხადებები: {mon.data ? mon.data.credits : "…"}</p>
        </section>
      </div>
      {mon.data && (
        <p className="mt-3 text-sm text-muted-foreground">
          შემდეგი სტანდარტული განცხადება: <strong className="text-foreground">{PUBLICATION_METHOD_LABEL[mon.data.quote.method]}</strong>
          {mon.data.quote.method === "paid" && ` · ${formatTetri(mon.data.quote.fee)}`}
        </p>
      )}
      {(wallet.isError || mon.isError) && (
        <Button variant="outline" className="mt-3 rounded-full" onClick={() => { void wallet.refetch(); void mon.refetch(); }}>
          მონაცემები ვერ ჩაიტვირთა — თავიდან ცდა
        </Button>
      )}

      <section className="mt-10">
        <h2 className="text-2xl">განცხადებების პაკეტები</h2>
        <p className="mt-1 text-sm text-muted-foreground">დაზოგე თანხა და განათავსე მეტი განცხადება.</p>
        <div className="mt-5 grid gap-4 sm:grid-cols-3">
          {mon.data?.packages.map((p) => {
            const active = selected?.service === "package" && selected.code === p.code;
            return (
              <button key={p.code} type="button" onClick={() => choose({ service: "package", code: p.code, tetri: p.tetri })}
                className={cn("surface p-5 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-card", active && "ring-2 ring-primary")}>
                <p className="text-lg font-semibold">{p.credits} განცხადება</p>
                <p className="mt-3 text-3xl font-semibold">{formatTetri(p.tetri)}</p>
                <p className="mt-2 text-sm text-muted-foreground">ერთი განცხადება — {formatTetri(Math.round(perListingTetri(p)))}</p>
                {mon.data && packageSavingsPercent(p, mon.data.quote.standard_fee) > 0 && (
                  <p className="mt-1 text-sm font-medium text-primary">დაზოგე {packageSavingsPercent(p, mon.data.quote.standard_fee)}%</p>
                )}
              </button>
            );
          })}
        </div>
        <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
          <li>პაკეტის განცხადებები ჩაგერიცხებათ მხოლოდ დადასტურებული გადახდის შემდეგ და ვადა არ გასდით.</li>
          <li>პაკეტი გამოიყენება მხოლოდ სტანდარტული განცხადების გამოსაქვეყნებლად — არ გადაიცვლება თანხაზე ან VIP სერვისზე და არ გადაეცემა სხვა ანგარიშს.</li>
          <li>გამოქვეყნებული განცხადების წაშლა გამოყენებულ განცხადებას არ აბრუნებს. კანონით გათვალისწინებული დაბრუნების უფლებები ძალაშია.</li>
        </ul>
      </section>

      <section className="mt-10 surface p-6">
        <h2 className="text-lg font-medium">ბალანსის შევსება</h2>
        <div className="mt-4 flex flex-wrap gap-3">
          {(mon.data?.topups ?? []).map((amount) => (
            <Button key={amount} variant={selected?.service === "topup" && selected.tetri === amount && !custom ? "default" : "outline"} size="lg" className="rounded-full"
              onClick={() => { setCustom(""); choose({ service: "topup", tetri: amount }); }}>
              {(amount / 100).toFixed(0)} ₾
            </Button>
          ))}
          <label className="flex items-center gap-2 text-sm">
            <input inputMode="decimal" placeholder="სხვა თანხა" value={custom} aria-label="სხვა თანხა ლარში"
              onChange={(e) => { setCustom(e.target.value); const t = Math.round(Number(e.target.value.replace(",", ".")) * 100); if (t >= 100 && t <= 50000) choose({ service: "topup", tetri: t }); else setSelected(null); }}
              className="h-11 w-32 rounded-full border border-input bg-card px-4 outline-none focus-visible:border-primary" />
            ₾
          </label>
        </div>
        {custom && !customValid && <p className="mt-2 text-xs text-destructive">თანხა უნდა იყოს 1-დან 500 ₾-მდე.</p>}
        <p className="mt-3 text-xs text-muted-foreground">ბალანსი გამოიყენება განცხადებისა და პრომო სერვისების საფასურისთვის; განაღდება და სხვა ანგარიშზე გადაცემა შეუძლებელია.</p>
      </section>

      {selected && (
        <section className="mt-6 surface space-y-4 p-6">
          <p className="text-sm">
            {selected.service === "package" ? "პაკეტის შეძენა" : "ბალანსის შევსება"} · ბარათით · <strong>{formatTetri(selected.tetri)}</strong>
          </p>
          <LegalConsent id="wallet-consent" kind={selected.service} checked={accepted} onChange={setAccepted} amountTetri={selected.tetri} />
          <p className="text-xs text-muted-foreground">სატესტო რეჟიმი — რეალური თანხა არ ჩამოიჭრება.</p>
          <Button className="rounded-full px-8" disabled={!accepted || busy} onClick={() => void pay()}>
            {selected.service === "package" ? "პაკეტის შეძენა" : "ბალანსის შევსება"}
          </Button>
        </section>
      )}

      <section className="mt-10">
        <h2 className="text-lg font-medium">ტრანზაქციების ისტორია</h2>
        {wallet.data && wallet.data.transactions.length === 0 && <p className="mt-3 text-sm text-muted-foreground">ტრანზაქციები ჯერ არ არის.</p>}
        <ul className="mt-3 divide-y divide-border surface">
          {wallet.data?.transactions.map((tx) => (
            <li key={tx.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span>
                {KIND_LABEL[tx.kind]}
                <span className="block text-xs text-muted-foreground">{new Date(tx.created_at).toLocaleString("ka-GE", { timeZone: "Asia/Tbilisi" })}</span>
              </span>
              <span className={tx.amount_tetri < 0 ? "text-destructive" : "text-primary"}>
                {tx.amount_tetri > 0 ? "+" : ""}{formatTetri(tx.amount_tetri)}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

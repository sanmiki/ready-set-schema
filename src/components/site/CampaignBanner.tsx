import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";

import { getCampaignBanner } from "@/lib/monetization.functions";

// Shown only while an admin-enabled campaign is running (checked by server time).
export function CampaignBanner() {
  const { data } = useQuery({ queryKey: ["campaign-banner"], queryFn: () => getCampaignBanner(), staleTime: 60_000 });
  if (!data || new Date(data.ends_at) <= new Date()) return null;
  const ends = new Date(data.ends_at).toLocaleString("ka-GE", { timeZone: "Asia/Tbilisi", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="container-page mt-8 animate-in fade-in duration-500">
      <div className="flex flex-col gap-4 rounded-3xl border border-border bg-sage-soft p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
        <div className="max-w-2xl">
          <h2 className="text-2xl font-semibold text-sage-deep">{data.title}</h2>
          <p className="mt-2 text-sm text-foreground/80">{data.description}</p>
          <p className="mt-2 text-xs text-muted-foreground">შეთავაზება მოქმედებს {ends}-მდე. VIP და სხვა პრომო სერვისები ფასიანია.</p>
        </div>
        <Link to="/sell" className="inline-flex h-12 shrink-0 items-center justify-center rounded-full bg-foreground px-6 text-sm font-medium text-background transition-transform duration-300 hover:-translate-y-0.5">
          განცხადების დამატება
        </Link>
      </div>
    </section>
  );
}

import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { publishableClient } from "./db";
import { LEGAL_CONSENT_REQUIRED } from "./legal";

export type PackageOption = { code: string; credits: number; tetri: number };
export type PublicationQuote = { method: "campaign" | "free" | "credit" | "paid"; fee: number; credits: number; standard_fee: number };
export type MyMonetization = { credits: number; quote: PublicationQuote; packages: PackageOption[]; topups: number[] };

export const getMyMonetization = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<MyMonetization> => {
    const db = context.supabase;
    const [credits, quote, packages, topups] = await Promise.all([
      db.rpc("my_listing_credits"), db.rpc("publication_quote"), db.rpc("package_list"), db.rpc("topup_amounts"),
    ]);
    if (credits.error || quote.error || packages.error || topups.error) throw new Error("monetization_read_failed");
    return { credits: credits.data ?? 0, quote: quote.data as unknown as PublicationQuote, packages: packages.data ?? [], topups: topups.data ?? [] };
  });

export type CampaignBanner = { title: string; description: string; ends_at: string } | null;
// Public: only the banner text and end date of a campaign that is running right now.
export const getCampaignBanner = createServerFn({ method: "GET" }).handler(async (): Promise<CampaignBanner> => {
  const { data, error } = await publishableClient().rpc("campaign_banner");
  if (error) return null;
  return data?.[0] ?? null;
});

const walletOrderSchema = z.object({
  service: z.enum(["package", "topup"]),
  packageCode: z.string().max(40).nullable().default(null),
  amountTetri: z.number().int().min(100).max(50000).nullable().default(null),
  legalConsent: z.object({ accepted: z.literal(true), key: z.string().min(8).max(100) }),
});

const ORDER_ERRORS: Record<string, string> = {
  disabled: "ონლაინ გადახდა ამჟამად გამორთულია.",
  invalid: "აირჩიეთ ხელმისაწვდომი პაკეტი.",
  amount: "თანხა უნდა იყოს 1-დან 500 ₾-მდე.",
  not_found: "გადახდა ამ ანგარიშზე შეუძლებელია.",
  consent_required: LEGAL_CONSENT_REQUIRED,
};

// Prices come from the database; the browser only names the package or the amount.
export const startWalletPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: z.input<typeof walletOrderSchema>) => walletOrderSchema.parse(i))
  .handler(async ({ data, context }): Promise<{ ok: true; url: string } | { ok: false; message: string }> => {
    const { flittConfig, createFlittCheckout } = await import("./flitt.server");
    const cfg = flittConfig();
    if (cfg.environment !== "sandbox") return { ok: false, message: ORDER_ERRORS["disabled"] ?? "" };
    const db = context.supabase;
    let amount: number;
    if (data.service === "package") {
      const { data: list } = await db.rpc("package_list");
      const pk = (list ?? []).find((p) => p.code === data.packageCode);
      if (!pk) return { ok: false, message: ORDER_ERRORS["invalid"] ?? "" };
      amount = pk.tetri;
    } else {
      if (!data.amountTetri) return { ok: false, message: ORDER_ERRORS["amount"] ?? "" };
      amount = data.amountTetri;
    }
    const { error: consentError } = await db.rpc("record_legal_acceptance", { _context: data.service, _context_key: data.legalConsent.key, _amount_tetri: amount });
    if (consentError) return { ok: false, message: "თანხმობის შენახვა ვერ მოხერხდა. სცადეთ თავიდან." };
    const { data: created, error } = await db.rpc("create_wallet_order", {
      _service: data.service, _package: data.packageCode as string, _amount: amount, _consent_key: data.legalConsent.key, _environment: cfg.environment,
    });
    const res = created as { id?: string; amount?: number; error?: string } | null;
    if (error || !res?.id || !res.amount) return { ok: false, message: ORDER_ERRORS[res?.error ?? ""] ?? "გადახდის დაწყება ვერ მოხერხდა." };
    const origin = new URL(getRequest().url).origin;
    try {
      const url = await createFlittCheckout({
        orderId: res.id, amountTetri: res.amount,
        description: data.service === "package" ? "MEORADI listing package" : "MEORADI balance top-up",
        responseUrl: `${origin}/api/public/flitt-return?pid=${res.id}`,
        callbackUrl: `${origin}/api/public/flitt-callback`,
      });
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin.from("payments").update({ checkout_url: url }).eq("id", res.id).eq("user_id", context.userId).eq("status", "pending");
      return { ok: true, url };
    } catch {
      await db.rpc("cancel_payment_order", { _payment_id: res.id });
      return { ok: false, message: "გადახდის გვერდი ვერ გაიხსნა. სცადეთ მოგვიანებით." };
    }
  });

const BALANCE_ERRORS: Record<string, string> = {
  insufficient_balance: "ბალანსი არასაკმარისია. აირჩიეთ ბარათით გადახდა ან შეავსეთ ბალანსი.",
  free: "ეს გამოქვეყნება უფასოა.",
  not_found: "განცხადება ვერ მოიძებნა ან უკვე გამოქვეყნებულია.",
  invalid: "გადახდის მომზადება ვერ მოხერხდა.",
};

// Charges listing fee + saved promotion to the balance in one database transaction.
export const publishWithBalance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { productId: string; legalConsent: { accepted: true; key: string } }) =>
    z.object({ productId: z.string().uuid(), legalConsent: z.object({ accepted: z.literal(true), key: z.string().min(8).max(100) }) }).parse(i))
  .handler(async ({ data, context }): Promise<{ ok: true } | { ok: false; message: string }> => {
    const db = context.supabase;
    const { data: saved } = await db.from("listing_checkouts").select("tier,days,highlight,bump").eq("product_id", data.productId).maybeSingle();
    if (!saved) return { ok: false, message: BALANCE_ERRORS["invalid"] ?? "" };
    const [{ data: fee }, { data: promo }] = await Promise.all([
      db.rpc("listing_fee_quote"),
      db.rpc("promotion_quote", { _tier: saved.tier as string, _days: saved.days, _highlight: saved.highlight, _bump: saved.bump }),
    ]);
    const key = data.legalConsent.key;
    if ((fee ?? 0) > 0) {
      const { error } = await db.rpc("record_legal_acceptance", { _context: "listing", _context_key: key, _product_id: data.productId, _amount_tetri: fee ?? 0 });
      if (error) return { ok: false, message: "თანხმობის შენახვა ვერ მოხერხდა." };
    }
    if ((promo ?? 0) > 0) {
      const { error } = await db.rpc("record_legal_acceptance", { _context: "promotion", _context_key: key, _product_id: data.productId, _amount_tetri: promo ?? 0 });
      if (error) return { ok: false, message: "თანხმობის შენახვა ვერ მოხერხდა." };
    }
    const { data: res, error } = await db.rpc("publish_checkout_with_balance", { _product_id: data.productId, _consent_key: key });
    if (error) { console.error("publish_checkout_with_balance", error.message); return { ok: false, message: "გამოქვეყნება ვერ მოხერხდა — თანხა არ ჩამოგეჭრათ." }; }
    if (res !== "published") return { ok: false, message: BALANCE_ERRORS[res ?? ""] ?? "გამოქვეყნება ვერ მოხერხდა." };
    return { ok: true };
  });

// ---- Admin ----
export type AdminMonetization = {
  settings: { listing_fee_tetri: number; first_listing_free: boolean; topup_amounts_tetri: number[] };
  packages: { code: string; credits: number; tetri: number; active: boolean; sort_order: number }[];
  prices: Record<string, number>;
  campaigns: { id: string; title: string; description: string; starts_at: string; ends_at: string; active: boolean; per_user_limit: number | null; show_banner: boolean }[];
  server_now: string;
};

export const adminMonetization = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminMonetization> => {
    const { data, error } = await context.supabase.rpc("admin_monetization");
    if (error) throw new Error("forbidden");
    return data as unknown as AdminMonetization;
  });

const updateSchema = z.object({
  fee: z.number().int().min(0).max(100000),
  firstFree: z.boolean(),
  topups: z.array(z.number().int().min(100).max(50000)).min(1).max(8),
  packages: z.array(z.object({ code: z.string(), credits: z.number().int().min(1).max(10000), tetri: z.number().int().min(1).max(10000000), active: z.boolean() })),
  prices: z.record(z.string(), z.number().int().min(0).max(1000000)),
});
export const adminUpdateMonetization = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: z.input<typeof updateSchema>) => updateSchema.parse(i))
  .handler(async ({ data, context }) => {
    const { data: r, error } = await context.supabase.rpc("admin_update_monetization", {
      _fee: data.fee, _first_free: data.firstFree, _topups: data.topups, _packages: data.packages as never, _prices: data.prices as never,
    });
    if (error || r !== "ok") return { ok: false as const, message: "შენახვა ვერ მოხერხდა — შეამოწმეთ მნიშვნელობები." };
    return { ok: true as const };
  });

const campaignSchema = z.object({
  id: z.string().uuid().nullable(), title: z.string().trim().min(1).max(120), description: z.string().max(500),
  startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }),
  active: z.boolean(), perUserLimit: z.number().int().min(1).max(100000).nullable(), showBanner: z.boolean(),
});
export const adminSaveCampaign = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: z.input<typeof campaignSchema>) => campaignSchema.parse(i))
  .handler(async ({ data, context }) => {
    if (new Date(data.endsAt) <= new Date(data.startsAt)) return { ok: false as const, message: "დასრულების დრო უნდა იყოს დაწყების შემდეგ." };
    const { error } = await context.supabase.rpc("admin_save_campaign", {
      _id: data.id as string, _title: data.title, _description: data.description, _starts: data.startsAt, _ends: data.endsAt,
      _active: data.active, _limit: data.perUserLimit as number, _banner: data.showBanner,
    });
    if (error) return { ok: false as const, message: "კამპანიის შენახვა ვერ მოხერხდა." };
    return { ok: true as const };
  });

export type MonetizationStats = Record<string, number>;
export const adminMonetizationStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { from: string; to: string; includeSandbox: boolean }) =>
    z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }), includeSandbox: z.boolean() }).parse(i))
  .handler(async ({ data, context }): Promise<MonetizationStats> => {
    const { data: r, error } = await context.supabase.rpc("admin_monetization_stats", { _from: data.from, _to: data.to, _include_sandbox: data.includeSandbox });
    if (error) throw new Error("forbidden");
    return r as unknown as MonetizationStats;
  });

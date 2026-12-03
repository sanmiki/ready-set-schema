// Listing fee rules. The database (publish_listing / publication_method_for) is the
// authority; these helpers only describe the same rules for display and tests.
export const LISTING_FEE_TETRI = 15;
export const TOPUP_CHOICES_TETRI = [100, 300, 500, 1000, 2000] as const;

export const LISTING_PACKAGES = [
  { code: "pack_10", credits: 10, tetri: 130 },
  { code: "pack_50", credits: 50, tetri: 600 },
  { code: "pack_100", credits: 100, tetri: 1000 },
] as const;

export type PublicationMethod = "campaign" | "free" | "credit" | "balance" | "card";

// Priority: campaign → first free → package credit → balance → card.
export function choosePublicationMethod(s: {
  campaignActive: boolean; firstFreeUsed: boolean; credits: number; balanceTetri: number; feeTetri: number;
}): PublicationMethod {
  if (s.campaignActive) return "campaign";
  if (!s.firstFreeUsed || s.feeTetri === 0) return "free";
  if (s.credits > 0) return "credit";
  if (s.balanceTetri >= s.feeTetri) return "balance";
  return "card";
}

export function feeForNextListing(publishedBefore: number): number {
  return publishedBefore > 0 ? LISTING_FEE_TETRI : 0;
}

export function canPayFromBalance(balanceTetri: number, feeTetri: number): boolean {
  return balanceTetri >= feeTetri;
}

export function perListingTetri(pkg: { credits: number; tetri: number }): number {
  return pkg.tetri / pkg.credits;
}

// Savings versus buying the same number of listings one by one, rounded down to whole percent.
export function packageSavingsPercent(pkg: { credits: number; tetri: number }, feeTetri = LISTING_FEE_TETRI): number {
  const full = pkg.credits * feeTetri;
  return Math.floor(((full - pkg.tetri) / full) * 100);
}

export function formatTetri(tetri: number): string {
  return `${(tetri / 100).toFixed(2)} ₾`;
}

export const PUBLICATION_METHOD_LABEL: Record<string, string> = {
  campaign: "უფასო კამპანია",
  free: "პირველი განცხადება — უფასო",
  credit: "პაკეტის კრედიტი",
  paid: "ბალანსი ან ბარათი",
};

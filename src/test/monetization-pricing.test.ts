import { describe, expect, it } from "vitest";

import { choosePublicationMethod, formatTetri, LISTING_FEE_TETRI, LISTING_PACKAGES, packageSavingsPercent, TOPUP_CHOICES_TETRI } from "@/lib/pricing";

const base = { campaignActive: false, firstFreeUsed: true, credits: 0, balanceTetri: 0, feeTetri: LISTING_FEE_TETRI };

describe("standard listing price", () => {
  it("is 15 tetri (0.15 ₾)", () => {
    expect(LISTING_FEE_TETRI).toBe(15);
    expect(formatTetri(LISTING_FEE_TETRI)).toBe("0.15 ₾");
  });
});

describe("listing packages", () => {
  it("10 listings cost 1.30 ₾ and save 13%", () => {
    const p = LISTING_PACKAGES[0];
    expect([p.credits, p.tetri, packageSavingsPercent(p)]).toEqual([10, 130, 13]);
  });
  it("50 listings cost 6.00 ₾ and save 20%", () => {
    const p = LISTING_PACKAGES[1];
    expect([p.credits, p.tetri, packageSavingsPercent(p)]).toEqual([50, 600, 20]);
  });
  it("100 listings cost 10.00 ₾ and save 33%", () => {
    const p = LISTING_PACKAGES[2];
    expect([p.credits, p.tetri, packageSavingsPercent(p)]).toEqual([100, 1000, 33]);
  });
});

describe("publication priority", () => {
  it("campaign wins over everything", () => expect(choosePublicationMethod({ ...base, campaignActive: true, firstFreeUsed: false, credits: 5, balanceTetri: 999 })).toBe("campaign"));
  it("first free before credits", () => expect(choosePublicationMethod({ ...base, firstFreeUsed: false, credits: 5 })).toBe("free"));
  it("credit before balance", () => expect(choosePublicationMethod({ ...base, credits: 1, balanceTetri: 999 })).toBe("credit"));
  it("balance before card", () => expect(choosePublicationMethod({ ...base, balanceTetri: 15 })).toBe("balance"));
  it("card when balance is short", () => expect(choosePublicationMethod({ ...base, balanceTetri: 14 })).toBe("card"));
});

it("suggested top-ups are 1, 3, 5, 10, 20 ₾", () => expect([...TOPUP_CHOICES_TETRI]).toEqual([100, 300, 500, 1000, 2000]));

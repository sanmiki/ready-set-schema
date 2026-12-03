import { describe, expect, it } from "vitest";

import { canPayFromBalance, feeForNextListing, formatTetri, LISTING_FEE_TETRI } from "@/lib/pricing";

describe("listing fee", () => {
  it("first listing is free", () => expect(feeForNextListing(0)).toBe(0));
  it("second and later listings cost 15 tetri", () => {
    expect(feeForNextListing(1)).toBe(15);
    expect(feeForNextListing(7)).toBe(15);
  });
  it("insufficient balance blocks publication", () => {
    expect(canPayFromBalance(14, LISTING_FEE_TETRI)).toBe(false);
    expect(canPayFromBalance(15, LISTING_FEE_TETRI)).toBe(true);
  });
  it("shows 0.15 ₾", () => expect(formatTetri(15)).toBe("0.15 ₾"));
});

import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_FILTER_FORM,
  EMPTY_HOLD_FORM,
  editedHoldSpec,
  holdForm,
  holdSpec,
  keyOwnerName,
  searchFilters,
} from "./teamRelay.logic";

describe("searchFilters", () => {
  it("sends only what was filled in, with whole UTC days", () => {
    expect(searchFilters(EMPTY_FILTER_FORM)).toEqual({});
    expect(
      searchFilters({
        ...EMPTY_FILTER_FORM,
        custodians: ["p1"],
        channels: ["c1", "c2"],
        from: "2026-12-01",
        to: "2026-12-02",
        types: ["messages", "edits"],
        text: "  invoice ",
      }),
    ).toEqual({
      custodians: ["p1"],
      channels: ["c1", "c2"],
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T23:59:59.999Z",
      kinds: [9, 11, 1111, 31010],
      text: "invoice",
    });
  });
});

describe("keyOwnerName", () => {
  const key = (pubkey: string) => ({ pubkey, addedAt: "", revokedAt: null });
  it("names a key from relay people first, then chat profiles", () => {
    const people = [{ displayName: "Bob", keys: [key("b1"), key("b2")] }];
    const profiles = [
      { pubkey: "b2", displayName: "bobby" },
      { pubkey: "c1", displayName: "Casey" },
    ];
    expect(keyOwnerName("b2", people, profiles)).toBe("Bob");
    expect(keyOwnerName("c1", people, profiles)).toBe("Casey");
    expect(keyOwnerName("zz", people, null)).toBeNull();
  });
});

describe("holdSpec", () => {
  it("needs a case id and leaves blank fields out", () => {
    expect(holdSpec({ ...EMPTY_HOLD_FORM, name: "x" })).toBeNull();
    expect(
      holdSpec({ ...EMPTY_HOLD_FORM, caseId: " C-1 ", custodians: ["p1"], to: "2027-01-31" }),
    ).toEqual({
      caseId: "C-1",
      custodians: ["p1"],
      to: "2027-01-31T23:59:59.999Z",
    });
  });
});

describe("editedHoldSpec", () => {
  it("keeps a bound's exact time unless its day was changed", () => {
    const hold = {
      id: "h1",
      version: 3,
      caseId: "C-1",
      name: "",
      custodians: ["p1"],
      channels: [],
      query: null,
      from: "2026-03-01T09:30:00.000Z",
      to: "2026-04-01T17:00:00.000Z",
      status: "active" as const,
      createdBy: "p-bob",
      createdAt: "2026-03-01T09:30:00.000Z",
    };
    const form = { ...holdForm(hold), custodians: ["p1", "p2"], to: "2026-05-01" };
    expect(editedHoldSpec(form, hold)).toEqual({
      caseId: "C-1",
      custodians: ["p1", "p2"],
      from: "2026-03-01T09:30:00.000Z",
      to: "2026-05-01T23:59:59.999Z",
    });
  });
});

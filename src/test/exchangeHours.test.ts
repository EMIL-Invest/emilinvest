import { afterEach, describe, expect, it, vi } from "vitest";
import { getExchangeInfo, isExchangeOpen } from "@/lib/exchangeHours";

// Tidspunkter i UTC. Desember: New York = UTC-5, Oslo = UTC+1.
const vedTid = (iso: string) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(iso));
};

afterEach(() => vi.useRealTimers());

describe("23/5-handel for amerikanske aksjer", () => {
  it.each([
    ["2026-12-14T15:00:00Z", true, "mandag 10:00 NY (ordinær tid)"],
    ["2026-12-15T00:30:00Z", true, "mandag 19:30 NY (etterbørs)"],
    ["2026-12-15T01:30:00Z", false, "mandag 20:30 NY (daglig pause)"],
    ["2026-12-15T02:00:00Z", true, "mandag 21:00 NY (nattøkt åpner)"],
    ["2026-12-15T07:00:00Z", true, "tirsdag 02:00 NY (natt)"],
    ["2026-12-14T01:59:00Z", false, "søndag 20:59 NY"],
    ["2026-12-14T02:00:00Z", true, "søndag 21:00 NY (uka åpner)"],
    ["2026-12-19T00:59:00Z", true, "fredag 19:59 NY"],
    ["2026-12-19T01:00:00Z", false, "fredag 20:00 NY (uka stenger)"],
    ["2026-12-19T02:30:00Z", false, "fredag 21:30 NY (ingen lørdagsøkt)"],
    ["2026-12-19T15:00:00Z", false, "lørdag"],
    ["2026-12-25T02:30:00Z", false, "torsdag 21:30 NY før 1. juledag"],
    ["2026-12-25T15:00:00Z", false, "1. juledag"],
    ["2026-12-28T02:00:00Z", true, "søndag 21:00 NY etter jul"],
  ])("%s -> %s (%s)", (iso, forventet) => {
    vedTid(iso);
    expect(isExchangeOpen("NASDAQ")).toBe(forventet);
    expect(isExchangeOpen("NYSE")).toBe(forventet);
  });

  it("viser åpningstider i norsk tid", () => {
    vedTid("2026-12-14T22:00:00Z");
    expect(getExchangeInfo("NASDAQ").hoursText).toBe(
      "døgnåpent fra mandag kl. 03:00 til lørdag kl. 02:00 norsk tid, med pause 02:00-03:00 hver natt",
    );
  });
});

describe("Oslo Børs er uendret", () => {
  it.each([
    ["2026-12-14T08:30:00Z", true],
    ["2026-12-14T15:30:00Z", false],
    ["2026-12-24T10:00:00Z", false],
  ])("%s -> %s", (iso, forventet) => {
    vedTid(iso);
    expect(isExchangeOpen("OSL")).toBe(forventet);
  });
});

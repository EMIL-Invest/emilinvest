import { supabase } from "@/integrations/supabase/client";
import { KRAV_ANTALL_AKSJER } from "@/lib/konkurranseregler";
import type { LeaderboardEntry, Participant, PortfolioHolding, StockQuote } from "@/hooks/useCompetition";

/**
 * Ledertavlen i konkurransen: henting og utregning, utenfor React.
 *
 * Ligger her (og ikke bare i useCompetition) slik at forsiden kan hente
 * tavla i forkant, når musa går over «Gå til konkurransen». Da står tavla
 * ferdig i det øyeblikket konkurransesiden tegnes, og overgangen kan la
 * radene på forsiden gli rett over i radene på tavla.
 */

export interface Tavle {
  monthly: LeaderboardEntry[];
  yearly: LeaderboardEntry[];
  all_time: LeaderboardEntry[];
}

export interface Grunnlag {
  deltakere: Participant[];
  poster: PortfolioHolding[];
  tickere: string[];
  /** Siste kjente priser fra priscachen. Raskt, men ikke live. */
  cacheKurser: Record<string, StockQuote>;
}

export const TOM_TAVLE: Tavle = { monthly: [], yearly: [], all_time: [] };

/** Verdien av en portefølje. Kontanter (ASK) teller fullt; uten kurs brukes kjøpskursen. */
export const porteføljeverdi = (poster: PortfolioHolding[], kurser: Record<string, StockQuote>): number => {
  let sum = 0;
  for (const p of poster) {
    if (p.ticker === "ASK") {
      sum += Number(p.quantity);
    } else {
      const kurs = kurser[p.ticker];
      sum += (kurs && kurs.price > 0 ? kurs.price : Number(p.average_purchase_price)) * Number(p.quantity);
    }
  }
  return sum;
};

export const beregnTavle = (g: Grunnlag, kurser: Record<string, StockQuote>): Tavle => {
  const periode = (type: keyof Tavle): LeaderboardEntry[] => {
    const rader: LeaderboardEntry[] = g.deltakere.map((d) => {
      const poster = g.poster.filter((p) => p.participant_id === d.id);
      const verdi = porteføljeverdi(poster, kurser);
      const start = Number(
        type === "monthly" ? d.monthly_start_value : type === "yearly" ? d.yearly_start_value : d.all_time_start_value,
      );
      const antallAksjer = poster.filter((p) => p.ticker !== "ASK").length;
      return {
        participant_id: d.id,
        display_name: d.display_name,
        portfolio_value: verdi,
        return_percentage: start > 0 ? ((verdi - start) / start) * 100 : 0,
        rank: 0,
        antall_aksjer: antallAksjer,
        kvalifisert: antallAksjer >= KRAV_ANTALL_AKSJER,
      };
    });

    // Sorter på avkastning, men ranger bare dem som oppfyller
    // diversifiseringskravet. De øvrige får rank 0 og vises i en egen
    // gruppe under tabellen, slik at det er tydelig hva som mangler.
    rader.sort((a, b) => b.return_percentage - a.return_percentage);
    let plass = 0;
    rader.forEach((r) => {
      r.rank = r.kvalifisert ? ++plass : 0;
    });
    return rader;
  };
  return { monthly: periode("monthly"), yearly: periode("yearly"), all_time: periode("all_time") };
};

const hent = async (): Promise<Grunnlag | null> => {
  const [{ data: deltakere, error }, { data: poster, error: feil2 }] = await Promise.all([
    supabase.from("competition_participants").select("*").eq("is_active", true),
    supabase.from("competition_portfolios").select("*"),
  ]);
  if (error || feil2) {
    console.error("Kunne ikke hente ledertavlen:", error ?? feil2);
    return null;
  }

  const tickere = [...new Set((poster ?? []).filter((p) => p.ticker !== "ASK").map((p) => p.ticker))];
  const cacheKurser: Record<string, StockQuote> = {};
  if (tickere.length > 0) {
    // stock_price_cache mangler i de genererte typene
    const { data: cache } = await (supabase.from as (t: string) => ReturnType<typeof supabase.from>)("stock_price_cache")
      .select("ticker, price")
      .in("ticker", tickere);
    for (const r of (cache ?? []) as unknown as { ticker: string; price: number }[]) {
      if (Number(r.price) > 0) {
        cacheKurser[r.ticker] = {
          ticker: r.ticker,
          price: Number(r.price),
          change: 0,
          changePercent: 0,
          currency: "NOK",
          fraCache: true,
        };
      }
    }
  }

  return {
    deltakere: (deltakere ?? []) as unknown as Participant[],
    poster: (poster ?? []) as PortfolioHolding[],
    tickere,
    cacheKurser,
  };
};

let grunnlag: { tid: number; løfte: Promise<Grunnlag | null> } | null = null;

/** Henter deltakere, porteføljer og cachede priser. Gjenbruker en henting som er yngre enn maksAlder. */
export const hentGrunnlag = (maksAlder = 30_000): Promise<Grunnlag | null> => {
  if (!grunnlag || Date.now() - grunnlag.tid > maksAlder) {
    grunnlag = { tid: Date.now(), løfte: hent() };
  }
  return grunnlag.løfte;
};

let sist: { tid: number; tavle: Tavle } | null = null;

export const lagreTavle = (tavle: Tavle) => {
  sist = { tid: Date.now(), tavle };
};

/** Tavla slik den sist ble regnet ut, hvis den er fersk nok til å vises med en gang. */
export const sisteKjenteTavle = (maksAlder = 120_000): Tavle | null =>
  sist && Date.now() - sist.tid < maksAlder ? sist.tavle : null;

/** Start hentingen i forkant. Løftet løses når tavla er klar til å vises. */
export const forhåndshentTavle = async (): Promise<void> => {
  if (sisteKjenteTavle(60_000)) return;
  const g = await hentGrunnlag();
  if (g && !sisteKjenteTavle(60_000)) lagreTavle(beregnTavle(g, g.cacheKurser));
};

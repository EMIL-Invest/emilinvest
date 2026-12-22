import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { StockQuote } from "@/hooks/useCompetition";
import { beregnTavle, hentGrunnlag, type Tavle } from "@/lib/ledertavle";

/**
 * Lett variant av ledertavlen for forsiden.
 *
 * useCompetition henter auth, hele aksjeuniverset og brukerens egen
 * portefølje i tillegg - mer enn en teaser på forsiden trenger. Denne
 * gjør tre spørringer og regner ut det samme månedstallet, med samme
 * kvalifiseringskrav (KRAV_ANTALL_AKSJER) slik at plasseringene her og
 * på /konkurranse aldri spriker.
 *
 * Tabellene er lesbare uten innlogging - ledertavlen er åpen, og det
 * står i personvernerklæringen at visningsnavn og avkastning vises.
 */

export interface ToppNavn {
  id: string;
  navn: string;
  avkastning: number;
}

/** Den innloggedes egen status i månedslisten - til «din plass»-raden på forsiden. */
export interface MinPlass {
  /** 1-basert plassering blant de kvalifiserte, eller null hvis ikke kvalifisert. */
  plass: number | null;
  avkastning: number;
  antallAksjer: number;
  kvalifisert: boolean;
  antallRangerte: number;
}

interface Rad extends ToppNavn {
  kvalifisert: boolean;
  antallAksjer: number;
}

export const useToppliste = (antall = 3) => {
  const [topp, setTopp] = useState<ToppNavn[]>([]);
  const [alle, setAlle] = useState<Rad[]>([]);
  const [antallDeltakere, setAntallDeltakere] = useState(0);
  const [laster, setLaster] = useState(true);

  const hent = useCallback(async () => {
    const g = await hentGrunnlag();
    if (!g || g.deltakere.length === 0) {
      setTopp([]);
      setAlle([]);
      setAntallDeltakere(0);
      setLaster(false);
      return;
    }
    setAntallDeltakere(g.deltakere.length);

    const vis = (tavle: Tavle) => {
      // Samme utregning og rekkefølge som ledertavla på /konkurranse:
      // kvalifiserte først, sortert på avkastning denne måneden
      const rader: Rad[] = tavle.monthly
        .map((e) => ({
          id: e.participant_id,
          navn: e.display_name,
          avkastning: e.return_percentage,
          kvalifisert: e.kvalifisert,
          antallAksjer: e.antall_aksjer,
        }))
        .sort((a, b) => (a.kvalifisert === b.kvalifisert ? b.avkastning - a.avkastning : a.kvalifisert ? -1 : 1));
      setAlle(rader);
      setTopp(
        rader
          .filter((r) => r.kvalifisert)
          .slice(0, antall)
          .map(({ id, navn, avkastning }) => ({ id, navn, avkastning })),
      );
      setLaster(false);
    };

    // Først siste kjente priser (priscachen), så live-kursene oppå.
    // Før falt forsiden tilbake på KJØPSKURS når live-kallet feilet (for
    // eksempel når kursfunksjonen sier «for mange forespørsler»), og da
    // så deltakere som har tapt penger ut som om de hadde tjent mye.
    vis(beregnTavle(g, g.cacheKurser));
    if (g.tickere.length === 0) return;
    try {
      const { data } = await supabase.functions.invoke("stock-prices", {
        body: { tickers: g.tickere },
      });
      const live: Record<string, StockQuote> = {};
      for (const q of (data?.quotes ?? []) as StockQuote[]) {
        if (q?.ticker && q.price > 0) live[q.ticker] = q;
      }
      if (Object.keys(live).length > 0) vis(beregnTavle(g, { ...g.cacheKurser, ...live }));
    } catch {
      // stille - cacheprisene over står
    }
  }, [antall]);

  /**
   * Plasseringen til en deltaker, regnet på nøyaktig samme liste som
   * toppen vises fra - så «du er nr. 7» og topplisten aldri spriker.
   */
  const finnPlass = useCallback(
    (participantId: string | null | undefined): MinPlass | null => {
      if (!participantId) return null;
      const rangerte = alle.filter((r) => r.kvalifisert);
      const i = rangerte.findIndex((r) => r.id === participantId);
      const meg = alle.find((r) => r.id === participantId);
      if (!meg) return null;
      return {
        plass: i >= 0 ? i + 1 : null,
        avkastning: meg.avkastning,
        antallAksjer: meg.antallAksjer,
        kvalifisert: meg.kvalifisert,
        antallRangerte: rangerte.length,
      };
    },
    [alle],
  );

  useEffect(() => {
    hent();
  }, [hent]);

  return { topp, antallDeltakere, laster, finnPlass };
};

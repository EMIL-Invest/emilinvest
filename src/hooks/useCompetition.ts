import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { User } from "@supabase/supabase-js";
import { isExchangeOpen, getExchangeFromTicker, getExchangeInfo, getExchangeName } from "@/lib/exchangeHours";
import { KRAV_ANTALL_AKSJER } from "@/lib/konkurranseregler";
import { beregnTavle, hentGrunnlag, lagreTavle, sisteKjenteTavle, TOM_TAVLE, type Tavle } from "@/lib/ledertavle";

export interface OsloStock {
  id: string;
  ticker: string;
  name: string;
  sector: string | null;
  is_active: boolean;
  exchange?: string;
}

export interface Participant {
  id: string;
  user_id: string;
  display_name: string;
  joined_at: string;
  is_active: boolean;
  all_time_start_value: number;
  monthly_start_value: number;
  yearly_start_value: number;
  /** Når porteføljen først ble gyldig (minst 5 aksjer). Null = ikke ennå. */
  qualified_at: string | null;
}

export interface PortfolioHolding {
  id: string;
  participant_id: string;
  ticker: string;
  quantity: number;
  average_purchase_price: number;
}

export interface LeaderboardEntry {
  participant_id: string;
  display_name: string;
  portfolio_value: number;
  return_percentage: number;
  /** 0 for de som ennå ikke er kvalifisert - de rangeres ikke. */
  rank: number;
  antall_aksjer: number;
  kvalifisert: boolean;
}

/**
 * Hvor mange ulike aksjer som kreves for å bli rangert på ledertavlen.
 * Selve tallet bor nå i src/lib/konkurranseregler.ts sammen med de andre
 * konkurransereglene; det re-eksporteres her fordi flere komponenter
 * allerede importerer det herfra.
 */
export { KRAV_ANTALL_AKSJER };

export interface StockQuote {
  ticker: string;
  price: number;
  change: number;
  changePercent: number;
  currency: string;
  /** Siste kjente pris fra priscachen, vist til live-kursen er hentet. Dagsendring er ukjent. */
  fraCache?: boolean;
}

const STARTING_CAPITAL = 100000;
const MAX_DAILY_TRANSACTIONS_PER_STOCK = 3;
export const useCompetition = () => {
  const [user, setUser] = useState<User | null>(null);
  const [participant, setParticipant] = useState<Participant | null>(null);
  const [holdings, setHoldings] = useState<PortfolioHolding[]>([]);
  const [availableStocks, setAvailableStocks] = useState<OsloStock[]>([]);
  const [quotes, setQuotes] = useState<Record<string, StockQuote>>({});
  // Er tavla nettopp hentet (for eksempel av forsiden i forkant), vises
  // den med en gang, uten plassholdere
  const [leaderboard, setLeaderboard] = useState<Tavle>(() => sisteKjenteTavle() ?? TOM_TAVLE);
  const [loading, setLoading] = useState(true);
  const [leaderboardLoading, setLeaderboardLoading] = useState(() => !sisteKjenteTavle());
  // Om vi vet hvem som er logget inn ennå. Før dette er «ingen bruker»
  // bare ukjent, ikke et svar.
  const [authKlar, setAuthKlar] = useState(false);
  const [quotesLoading, setQuotesLoading] = useState(false);

  // Fetch auth user
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setAuthKlar(true);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        // Samme bruker = samme objekt, ellers hentes deltakelsen på nytt
        // ved hver tokenfornyelse og siden tegnes om uten grunn
        const neste = session?.user ?? null;
        setUser((forrige) => (forrige?.id === neste?.id ? forrige : neste));
      }
    );

    return () => subscription.unsubscribe();
  }, []);

  // Fetch available stocks
  const fetchStocks = useCallback(async () => {
    const { data, error } = await supabase
      .from("oslo_stocks")
      .select("*, exchange")
      .eq("is_active", true)
      .order("name");

    if (error) {
      console.error("Error fetching stocks:", error);
      return;
    }

    setAvailableStocks(data || []);
  }, []);

  // Fetch participant data for current user
  const fetchParticipant = useCallback(async () => {
    if (!user) {
      setParticipant(null);
      setHoldings([]);
      return;
    }

    const { data, error } = await supabase
      .from("competition_participants")
      .select("*")
      .eq("user_id", user.id)
      .single();

    if (error && error.code !== "PGRST116") {
      console.error("Error fetching participant:", error);
      return;
    }

    setParticipant(data);

    if (data) {
      // Fetch holdings
      const { data: holdingsData, error: holdingsError } = await supabase
        .from("competition_portfolios")
        .select("*")
        .eq("participant_id", data.id);

      if (holdingsError) {
        console.error("Error fetching holdings:", holdingsError);
        return;
      }

      setHoldings(holdingsData || []);
    }
  }, [user]);

  // Fetch live quotes for all stocks
  const fetchQuotes = useCallback(async (tickers?: string[]) => {
    const tickersToFetch = tickers || availableStocks.map(s => s.ticker);
    if (tickersToFetch.length === 0) return;

    setQuotesLoading(true);
    try {
      // Edge-funksjonen godtar maks 250 tickere per kall - del opp i bolker
      // så kurslisten skalerer når aksjeuniverset vokser.
      const CHUNK = 150;
      const chunks: string[][] = [];
      for (let i = 0; i < tickersToFetch.length; i += CHUNK) {
        chunks.push(tickersToFetch.slice(i, i + CHUNK));
      }

      const results = await Promise.all(
        chunks.map((chunk) =>
          supabase.functions.invoke("stock-prices", { body: { tickers: chunk } })
        )
      );

      const quotesMap: Record<string, StockQuote> = {};
      for (const { data, error } of results) {
        if (error) {
          console.error("Error fetching quotes:", error?.message || "Unknown error");
          continue;
        }
        if (data?.quotes) {
          data.quotes.forEach((q: StockQuote) => {
            quotesMap[q.ticker] = q;
          });
        }
      }
      if (Object.keys(quotesMap).length > 0) {
        setQuotes(prev => ({ ...prev, ...quotesMap }));
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Unknown error";
      console.error("Error fetching quotes:", errorMessage);
    } finally {
      setQuotesLoading(false);
    }
  }, [availableStocks]);

  // Calculate portfolio value
  const calculatePortfolioValue = useCallback((
    holdingsList: PortfolioHolding[],
    quotesMap: Record<string, StockQuote>
  ): number => {
    let totalValue = 0;

    for (const holding of holdingsList) {
      if (holding.ticker === "ASK") {
        // Cash position - no conversion needed
        totalValue += Number(holding.quantity);
      } else {
        const quote = quotesMap[holding.ticker];
        if (quote && quote.price > 0) {
          totalValue += quote.price * Number(holding.quantity);
        } else {
          // Fallback to purchase price
          totalValue += Number(holding.average_purchase_price) * Number(holding.quantity);
        }
      }
    }

    return totalValue;
  }, []);

  // Get cash balance (ASK)
  const getCashBalance = useCallback((): number => {
    const cashHolding = holdings.find(h => h.ticker === "ASK");
    return cashHolding ? Number(cashHolding.quantity) : 0;
  }, [holdings]);

  // Ledertavlen. Først med siste kjente priser fra priscachen, så tavla
  // står på plass med en gang; så med live-kursene. Henting og utregning
  // bor i src/lib/ledertavle.ts, slik at forsiden kan hente i forkant.
  const fetchLeaderboard = useCallback(async (maksAlder = 30_000) => {
    const g = await hentGrunnlag(maksAlder);
    if (!g) return;

    const vis = (tavle: Tavle) => {
      lagreTavle(tavle);
      setLeaderboard(tavle);
      setLeaderboardLoading(false);
    };

    vis(beregnTavle(g, g.cacheKurser));
    if (g.tickere.length === 0) return;

    try {
      const { data, error: quotesError } = await supabase.functions.invoke("stock-prices", {
        body: { tickers: g.tickere },
      });

      if (!quotesError && data?.quotes) {
        const live: Record<string, StockQuote> = {};
        data.quotes.forEach((q: StockQuote) => {
          live[q.ticker] = q;
        });
        // Also update the quotes state for other components
        setQuotes((prev) => ({ ...prev, ...live }));
        vis(beregnTavle(g, { ...g.cacheKurser, ...live }));
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Unknown error";
      console.error("Error fetching quotes for leaderboard:", errorMessage);
    }
  }, []);

  // Join competition (atomic via database function: deltaker + startkapital i én transaksjon)
  const joinCompetition = async (displayName: string): Promise<{ error: Error | null }> => {
    if (!user) {
      return { error: new Error("Du må være innlogget for å delta") };
    }

    // Mobilnettlesere legger gjerne fanen i dvale, og da kan innloggingen
    // ha utløpt selv om siden fortsatt VISER deg som innlogget. getSession
    // fornyer tokenet ved behov; mangler sesjonen helt, sier vi det rett ut
    // i stedet for å sende et kall som blir avvist.
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      return {
        error: new Error(
          "Innloggingen din har utløpt. Last siden på nytt og logg inn igjen, så er påmeldingen ett trykk unna."
        ),
      };
    }

    const { data, error } = await supabase.rpc("competition_join", {
      _display_name: displayName,
    });

    if (error) {
      console.error("Error joining competition:", error);
      // Vis den faktiske årsaken - «Kunne ikke melde deg på» uten forklaring
      // gjorde mobilfeilsøkingen 1. september unødvendig vanskelig.
      return {
        error: new Error(
          error.message
            ? `Kunne ikke melde deg på: ${error.message}`
            : "Kunne ikke melde deg på konkurransen"
        ),
      };
    }

    const result = data as { success: boolean; error?: string };
    if (!result.success) {
      return { error: new Error(result.error || "Påmelding feilet") };
    }

    await fetchParticipant();
    return { error: null };
  };

  // Check daily transaction count for a specific stock.
  // NB: bruker UTC-midnatt slik at grensen samsvarer eksakt med serverens
  // date_trunc('day', now()) - ellers spriker UI og server med 1-2 timer i Norge.
  const getDailyTransactionCount = async (participantId: string, ticker: string): Promise<number> => {
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const tomorrow = new Date(today);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);

    const { count, error } = await supabase
      .from("competition_transactions")
      .select("*", { count: "exact", head: true })
      .eq("participant_id", participantId)
      .eq("ticker", ticker)
      .gte("executed_at", today.toISOString())
      .lt("executed_at", tomorrow.toISOString());

    if (error) {
      console.error("Error counting transactions:", error);
      return 0;
    }

    return count || 0;
  };

  // Get exchange for a stock
  const getStockExchange = (ticker: string): string => {
    const stock = availableStocks.find(s => s.ticker === ticker);
    return stock?.exchange || getExchangeFromTicker(ticker);
  };

  // Buy stock (atomic via database function)
  const buyStock = async (
    ticker: string,
    quantity: number,
    price: number
  ): Promise<{ error: Error | null; nyligKvalifisert?: boolean }> => {
    if (!participant) {
      return { error: new Error("Du må være påmeldt konkurransen") };
    }

    // Check if exchange is open (client-side check for UX, server enforces atomicity)
    const exchange = getStockExchange(ticker);
    if (!isExchangeOpen(exchange)) {
      const info = getExchangeInfo(exchange);
      const exchangeName = getExchangeName(exchange);
      return { 
        error: new Error(`${exchangeName} er stengt. Åpningstider: ${info.hoursText}`) 
      };
    }

    const { data, error } = await supabase.rpc("competition_buy_stock", {
      _participant_id: participant.id,
      _ticker: ticker,
      _quantity: quantity,
      _price: price,
    });

    if (error) {
      console.error("Error buying stock:", error);
      return { error: new Error("Kunne ikke gjennomføre kjøp") };
    }

    const result = data as { success: boolean; error?: string; nylig_kvalifisert?: boolean };
    if (!result.success) {
      return { error: new Error(result.error || "Kjøp feilet") };
    }

    await fetchParticipant();
    return { error: null, nyligKvalifisert: result.nylig_kvalifisert === true };
  };

  // Sell stock (atomic via database function)
  const sellStock = async (ticker: string, quantity: number, price: number): Promise<{ error: Error | null }> => {
    if (!participant) {
      return { error: new Error("Du må være påmeldt konkurransen") };
    }

    // Check if exchange is open (client-side check for UX, server enforces atomicity)
    const exchange = getStockExchange(ticker);
    if (!isExchangeOpen(exchange)) {
      const info = getExchangeInfo(exchange);
      const exchangeName = getExchangeName(exchange);
      return { 
        error: new Error(`${exchangeName} er stengt. Åpningstider: ${info.hoursText}`) 
      };
    }

    const { data, error } = await supabase.rpc("competition_sell_stock", {
      _participant_id: participant.id,
      _ticker: ticker,
      _quantity: quantity,
      _price: price,
    });

    if (error) {
      console.error("Error selling stock:", error);
      return { error: new Error("Kunne ikke gjennomføre salg") };
    }

    const result = data as { success: boolean; error?: string };
    if (!result.success) {
      return { error: new Error(result.error || "Salg feilet") };
    }

    await fetchParticipant();
    return { error: null };
  };

  // Helper to check if trading is allowed for a stock
  const checkTradingAllowed = async (ticker: string): Promise<{ allowed: boolean; reason?: string; dailyCount?: number }> => {
    const exchange = getStockExchange(ticker);
    
    if (!isExchangeOpen(exchange)) {
      const info = getExchangeInfo(exchange);
      const exchangeName = getExchangeName(exchange);
      return { 
        allowed: false, 
        reason: `${exchangeName} er stengt. Åpningstider: ${info.hoursText}` 
      };
    }

    if (participant) {
      const dailyCount = await getDailyTransactionCount(participant.id, ticker);
      if (dailyCount >= MAX_DAILY_TRANSACTIONS_PER_STOCK) {
        return { 
          allowed: false, 
          reason: `Maks ${MAX_DAILY_TRANSACTIONS_PER_STOCK} transaksjoner per dag nådd`,
          dailyCount
        };
      }
      return { allowed: true, dailyCount };
    }

    return { allowed: true };
  };

  // Aksjelisten trengs bare i Kjøp og selg, så siden venter ikke på den
  useEffect(() => {
    fetchStocks();
  }, [fetchStocks]);

  // Siden er klar når vi vet hvem du er og har hentet deltakelsen din.
  // Før ble loading satt til true på nytt hver gang innloggingen ble
  // kjent, slik at «Laster» blinket to ganger og siden hoppet.
  useEffect(() => {
    if (!authKlar) return;
    fetchParticipant().finally(() => setLoading(false));
  }, [authKlar, fetchParticipant]);

  // Vis siste kjente priser med en gang (ett raskt databasekall), så
  // porteføljeverdi og avkastning er riktige før live-kursene er hentet.
  // Uten dette faller verdiene tilbake til kjøpskurs i flere sekunder.
  useEffect(() => {
    supabase
      .from("stock_price_cache")
      .select("ticker, price")
      .then(({ data }) => {
        if (!data) return;
        setQuotes((prev) => {
          const neste = { ...prev };
          for (const r of data as { ticker: string; price: number }[]) {
            if (!neste[r.ticker] && Number(r.price) > 0) {
              neste[r.ticker] = {
                ticker: r.ticker,
                price: Number(r.price),
                change: 0,
                changePercent: 0,
                currency: "NOK",
                fraCache: true,
              };
            }
          }
          return neste;
        });
      });
  }, []);

  // Egne aksjer først: et lite kall som er ferdig lenge før hele kurslisten
  const egneTickere = holdings
    .filter((h) => h.ticker !== "ASK")
    .map((h) => h.ticker)
    .sort()
    .join(",");
  useEffect(() => {
    if (egneTickere) fetchQuotes(egneTickere.split(","));
  }, [egneTickere, fetchQuotes]);

  // Fetch quotes when stocks are loaded, then every 30 seconds
  useEffect(() => {
    if (availableStocks.length > 0) {
      fetchQuotes();
      const interval = setInterval(() => fetchQuotes(), 30 * 1000); // Every 30 seconds
      return () => clearInterval(interval);
    }
  }, [availableStocks.length, fetchQuotes]);

  // Fetch leaderboard periodically (less often since it uses cached quotes)
  useEffect(() => {
    fetchLeaderboard();
    const interval = setInterval(() => fetchLeaderboard(0), 60 * 1000); // Every 60 seconds
    return () => clearInterval(interval);
  }, [fetchLeaderboard]);

  return {
    user,
    participant,
    holdings,
    availableStocks,
    quotes,
    leaderboard,
    loading,
    leaderboardLoading,
    quotesLoading,
    joinCompetition,
    buyStock,
    sellStock,
    fetchQuotes,
    getCashBalance,
    calculatePortfolioValue,
    checkTradingAllowed,
    getStockExchange,
    STARTING_CAPITAL,
    MAX_DAILY_TRANSACTIONS_PER_STOCK,
  };
};

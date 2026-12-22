import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface StockQuote {
  ticker: string;
  price: number;
  change: number;
  changePercent: number;
  currency: string;
  /** Satt når Yahoo ikke svarte og prisen er siste lagrede, eldre enn ett minutt. */
  foreldet?: boolean;
}

// Validation constants
const MAX_TICKERS = 250;
const TICKER_REGEX = /^[A-Za-z0-9.-]{1,25}$/;

// Rate limiting configuration
interface RateLimitRecord {
  count: number;
  resetTime: number;
  blockedUntil: number;
  violations: number;
}

const rateLimitMap = new Map<string, RateLimitRecord>();
// Per nettverk (IP). Skolenett deler én adresse, så den må tåle mange
// samtidige. Det er ikke denne som beskytter Yahoo: det gjør de delte
// kursene under, som gjør at Yahoo spørres høyst én gang i minuttet per
// aksje uansett hvor mange som er inne.
const RATE_LIMIT = 120; // Max requests per window
const RATE_WINDOW = 60000; // 1 minute in milliseconds
const MAX_BACKOFF = 300000; // Maximum block time: 5 minutes

function getRateLimitInfo(identifier: string): { limited: boolean; retryAfter: number } {
  const now = Date.now();
  const record = rateLimitMap.get(identifier);
  
  // No record or window expired - reset
  if (!record || now > record.resetTime) {
    rateLimitMap.set(identifier, { 
      count: 1, 
      resetTime: now + RATE_WINDOW,
      blockedUntil: 0,
      violations: record?.violations || 0
    });
    return { limited: false, retryAfter: 0 };
  }
  
  // Currently blocked due to previous violations
  if (record.blockedUntil > now) {
    const retryAfter = Math.ceil((record.blockedUntil - now) / 1000);
    return { limited: true, retryAfter };
  }
  
  // Calculate dynamic limit based on violations (exponential backoff)
  const dynamicLimit = Math.max(5, RATE_LIMIT - (record.violations * 2));
  
  if (record.count >= dynamicLimit) {
    // Exceeded limit - apply exponential backoff
    record.violations = Math.min(record.violations + 1, 5);
    const backoffTime = Math.min(RATE_WINDOW * Math.pow(2, record.violations), MAX_BACKOFF);
    record.blockedUntil = now + backoffTime;
    const retryAfter = Math.ceil(backoffTime / 1000);
    console.log(`Rate limit violation #${record.violations} for IP, blocked for ${retryAfter}s`);
    return { limited: true, retryAfter };
  }
  
  record.count++;
  return { limited: false, retryAfter: 0 };
}

// Clean up old records periodically (every 100 requests)
let requestCount = 0;
function cleanupRateLimitMap() {
  requestCount++;
  if (requestCount % 100 === 0) {
    const now = Date.now();
    for (const [key, record] of rateLimitMap.entries()) {
      // Remove records that are expired and not blocked
      if (now > record.resetTime && now > record.blockedUntil) {
        rateLimitMap.delete(key);
      }
    }
  }
}

// ============================================================
// Valutakurser til NOK — hentes LIVE fra Yahoo Finance (USDNOK=X osv.,
// samme åpne API som aksjekursene) og caches i én time. Tidligere sto
// kursene hardkodet her, og en utdatert USD-kurs ga feil NOK-priser på
// utenlandske aksjer. Tabellen under er nå kun nødreserve hvis
// oppslaget feiler, slik at prisene aldri uteblir helt.
// NB: "GBp" (med liten p) er pence — LSE-aksjer noteres i pence hos
// Yahoo, så 1 GBp = GBP/100. Uten den verdsettes britiske aksjer ~7x feil.
// Hold denne logikken i sync med daily-snapshot/index.ts.
// ============================================================
const FX_FALLBACK: Record<string, number> = {
  "USD": 11.0,
  "DKK": 1.55,
  "EUR": 11.6,
  "SEK": 1.05,
  "GBP": 13.5,
  "CHF": 12.6,
  "JPY": 0.073,
  "TWD": 0.34,
  "CAD": 7.7,
};

const FX_TTL_MS = 60 * 60 * 1000; // 1 time
const fxCache = new Map<string, { promise: Promise<number | null>; at: number }>();

async function fetchFxFromYahoo(base: string): Promise<number | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${base}NOK%3DX?interval=1d&range=1d`;
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    });
    if (!response.ok) {
      console.error(`Valutaoppslag ${base}NOK feilet: ${response.status}`);
      return null;
    }
    const data = await response.json();
    const meta = data.chart?.result?.[0]?.meta;
    const rate = meta?.regularMarketPrice || meta?.previousClose || meta?.chartPreviousClose || null;
    return rate && rate > 0 ? rate : null;
  } catch (error) {
    console.error(`Valutaoppslag ${base}NOK feilet:`, error);
    return null;
  }
}

async function getFxToNok(currency: string): Promise<number> {
  if (currency === "NOK") return 1;
  const erPence = currency === "GBp" || currency === "GBX";
  const base = erPence ? "GBP" : currency;

  const now = Date.now();
  let entry = fxCache.get(base);
  if (!entry || now - entry.at > FX_TTL_MS) {
    // Promise caches slik at parallelle kall ikke utløser duplikate oppslag
    entry = { promise: fetchFxFromYahoo(base), at: now };
    fxCache.set(base, entry);
  }

  let rate = await entry.promise;
  if (!rate) {
    fxCache.delete(base); // prøv på nytt ved neste kall
    rate = FX_FALLBACK[base];
    if (rate === undefined) {
      console.warn(`Ukjent valuta "${currency}" — bruker kurs 1:1 mot NOK. Legg den til i FX_FALLBACK!`);
      return 1;
    }
    console.warn(`Bruker reservekurs for ${base}NOK: ${rate}`);
  }
  return erPence ? rate / 100 : rate;
}

// Map ticker to Yahoo Finance format
function getYahooTicker(ticker: string): string {
  // Remove existing suffix to normalize, then apply correct mapping
  const baseTicker = ticker.replace(/\.(OL|CO|ST|HE|L|PA|DE)$/i, "");
  
  const yahooMappings: Record<string, string> = {
    // Oslo Børs special cases
    "AKERBP": "AKRBP.OL",
    "AKRBP": "AKRBP.OL",
    "EQNR": "EQNR.OL",
    "KOG": "KOG.OL",
    "DNB": "DNB.OL",
    "TEL": "TEL.OL",
    "MOWI": "MOWI.OL",
    "ORK": "ORK.OL",
    "YAR": "YAR.OL",
    "SALM": "SALM.OL",
    "SUBC": "SUBC.OL",
    "NHY": "NHY.OL",
    "BAKKA": "BAKKA.OL",
    "SCATC": "SCATC.OL",
    "AKER": "AKER.OL",
    "FRO": "FRO.OL",
    "PGS": "PGS.OL",
    "AUSS": "AUSS.OL",
    "GJF": "GJF.OL",
    "STB": "STB.OL",
    "VEI": "VEI.OL",
    "LOKO": "LOKO.OL",
    "CADLR": "CADLR.OL",
    "PROT": "PROT.OL",
    "SATS": "SATS.OL",
    "VEND": "VEND.OL",
    
    // Copenhagen
    "NOVO-B": "NOVO-B.CO",
    
    // US stocks - no suffix
    "AAPL": "AAPL",
    "AMZN": "AMZN",
    "GOOGL": "GOOGL",
    "MSFT": "MSFT",
    "NVDA": "NVDA",
    "TSLA": "TSLA",
    "META": "META",
    "JPM": "JPM",
    "TSM": "TSM",
    "CCJ": "CCJ",
    "TTWO": "TTWO",
    "XYZ": "XYZ",
    
    // Crypto
    "BTC-USD": "BTC-USD",
    "ETH-USD": "ETH-USD",
    "SOL-USD": "SOL-USD",
  };

  // Check if we have a specific mapping
  if (yahooMappings[baseTicker]) {
    return yahooMappings[baseTicker];
  }

  // If ticker already has a known suffix, use as-is
  if (ticker.includes(".")) {
    return ticker;
  }

  // Default: assume it's already in Yahoo format
  return ticker;
}

async function fetchYahooQuote(originalTicker: string): Promise<StockQuote | null> {
  try {
    const yahooTicker = getYahooTicker(originalTicker);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?interval=1d&range=5d`;
    
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
    });

    if (!response.ok) {
      console.error(`Failed to fetch ${originalTicker} (${yahooTicker}): ${response.status}`);
      return null;
    }

    const data = await response.json();
    const result = data.chart?.result?.[0];
    
    if (!result) {
      console.error(`No result for ${originalTicker} (${yahooTicker})`);
      return null;
    }

    const meta = result.meta;
    const closes = result.indicators?.quote?.[0]?.close;
    
    // Amerikanske aksjer handles 23/5 fra 6. desember 2026 (Nasdaq og
    // NYSE Arca). Yahoo gir siste kurs inkludert før-, etter- og nattbørs
    // i meta.fulldayPrice; regularMarketPrice står stille på kl. 16-
    // sluttkursen. Konkurransen tillater handel hele døgnet, så prisen må
    // følge markedet utenom ordinær åpningstid også - ellers kan man kjøpe
    // til gammel kurs etter nyheter. For børser uten utvidet handel er
    // fulldayPrice lik regularMarketPrice.
    let price = meta.fulldayPrice > 0 ? meta.fulldayPrice : meta.regularMarketPrice;
    
    // If market is closed or price is 0, get the last available close price
    if (!price || price === 0) {
      if (closes && closes.length > 0) {
        for (let i = closes.length - 1; i >= 0; i--) {
          if (closes[i] !== null && closes[i] > 0) {
            price = closes[i];
            break;
          }
        }
      }
    }
    
    // Still no price? Use chartPreviousClose
    if (!price || price === 0) {
      price = meta.chartPreviousClose || meta.previousClose || 0;
    }

    // Calculate daily change from chart data (last two valid closes)
    let previousClose = price; // fallback: no change
    if (closes && closes.length >= 2) {
      // Find last two non-null close values
      const validCloses: number[] = [];
      for (let i = closes.length - 1; i >= 0 && validCloses.length < 2; i--) {
        if (closes[i] !== null && closes[i] > 0) {
          validCloses.unshift(closes[i]);
        }
      }
      if (validCloses.length === 2) {
        previousClose = validCloses[0]; // second-to-last valid close
      }
    }
    
    // Fallback to meta previousClose only if chart data wasn't sufficient
    if (previousClose === price) {
      previousClose = meta.previousClose || meta.chartPreviousClose || price;
    }

    const change = price - previousClose;
    const changePercent = previousClose > 0 ? (change / previousClose) * 100 : 0;
    
    const currency = meta.currency || "NOK";
    const fxRate = await getFxToNok(currency);
    const priceInNOK = price * fxRate;
    const changeInNOK = change * fxRate;
    
    console.log(`${originalTicker}: price=${price} ${currency} -> ${priceInNOK} NOK`);

    return {
      ticker: originalTicker, // Return the ORIGINAL ticker for frontend mapping
      price: Math.round(priceInNOK * 100) / 100,
      change: Math.round(changeInNOK * 100) / 100,
      changePercent: Math.round(changePercent * 100) / 100,
      currency: "NOK", // All prices converted to NOK
    };
  } catch (error) {
    console.error(`Error fetching ${originalTicker}:`, error);
    return null;
  }
}

// ============================================================
// DELTE KURSER
// Alle besøkende deler kursene i stock_price_cache. En kurs som er hentet
// det siste minuttet, brukes som den er. Er den eldre, «tar» ett kall den
// (hentes_til settes i samme UPDATE, som databasen gjør atomisk per rad),
// og bare det kallet spør Yahoo. Andre kall samtidig får den lagrede
// kursen, som da er høyst litt over ett minutt gammel. Slik spør vi Yahoo
// høyst omtrent én gang i minuttet per aksje, også når funksjonen kjører
// i flere instanser samtidig.
//
// updated_at oppdateres bare når kursen faktisk er hentet fra Yahoo.
// Kjøp og salg i konkurransen godtar bare kurser som er yngre enn 15
// minutter (se 30_hele_aksjer.sql), så en gammel lagret kurs kan aldri
// brukes til å handle.
// ============================================================
const FERSK_MS = 60 * 1000;
const HENTEFRIST_MS = 15 * 1000;

interface CacheRad {
  ticker: string;
  price: number;
  change: number | null;
  change_percent: number | null;
  updated_at: string;
}

// deno-lint-ignore no-explicit-any
type Admin = any;

function fraCache(r: CacheRad, foreldet: boolean): StockQuote {
  return {
    ticker: r.ticker,
    price: Number(r.price),
    change: Number(r.change ?? 0),
    changePercent: Number(r.change_percent ?? 0),
    currency: "NOK",
    ...(foreldet ? { foreldet: true } : {}),
  };
}

async function hentKurser(admin: Admin, tickere: string[], tving = false): Promise<StockQuote[]> {
  const naa = Date.now();
  const { data: rader, error } = await admin
    .from("stock_price_cache")
    .select("ticker, price, change, change_percent, updated_at")
    .in("ticker", tickere);
  if (error) console.error("Klarte ikke å lese priscachen:", error.message);
  const lagret = new Map<string, CacheRad>(((rader ?? []) as CacheRad[]).map((r) => [r.ticker, r]));

  const svar = new Map<string, StockQuote>();
  const gamle: string[] = [];
  const nye: string[] = [];
  for (const t of tickere) {
    const r = lagret.get(t);
    if (!r) nye.push(t);
    else if (!tving && naa - new Date(r.updated_at).getTime() < FERSK_MS && r.change !== null) svar.set(t, fraCache(r, false));
    else gamle.push(t);
  }

  // Ta de gamle: bare rader ingen andre holder på med akkurat nå
  let mine: string[] = [];
  if (gamle.length > 0) {
    const { data: tatt, error: feil } = await admin
      .from("stock_price_cache")
      .update({ hentes_til: new Date(naa + HENTEFRIST_MS).toISOString() })
      .in("ticker", gamle)
      .or(`hentes_til.is.null,hentes_til.lt.${new Date(naa).toISOString()}`)
      .select("ticker");
    if (feil) console.error("Klarte ikke å ta kurser:", feil.message);
    mine = ((tatt ?? []) as { ticker: string }[]).map((r) => r.ticker);
  }
  const minSet = new Set(mine);
  // Det et annet kall henter akkurat nå: bruk det som er lagret
  for (const t of gamle) {
    if (!minSet.has(t)) svar.set(t, fraCache(lagret.get(t)!, true));
  }

  // Hent fra Yahoo: de vi tok, og aksjer som aldri er hentet før
  const hentes = [...mine, ...nye];
  if (hentes.length > 0) {
    const ferske = await Promise.all(hentes.map((t) => fetchYahooQuote(t)));
    const lagres: Record<string, unknown>[] = [];
    hentes.forEach((t, i) => {
      const q = ferske[i];
      if (q && q.price > 0) {
        svar.set(t, q);
        lagres.push({
          ticker: q.ticker,
          price: q.price,
          change: q.change,
          change_percent: q.changePercent,
          updated_at: new Date().toISOString(),
          hentes_til: null,
        });
      } else if (lagret.has(t)) {
        // Yahoo svarte ikke: siste lagrede kurs, merket som foreldet.
        // hentes_til står til fristen går ut, som en liten pause før neste forsøk.
        svar.set(t, fraCache(lagret.get(t)!, true));
      }
    });
    if (lagres.length > 0) {
      const { error: lagreFeil } = await admin.from("stock_price_cache").upsert(lagres, { onConflict: "ticker" });
      if (lagreFeil) console.error("Klarte ikke å oppdatere priscachen:", lagreFeil.message);
    }
    console.log(`Yahoo: ${lagres.length} av ${hentes.length} hentet, ${tickere.length - hentes.length} fra delte kurser`);
  }

  return tickere.map((t) => svar.get(t)).filter((q): q is StockQuote => !!q && q.price > 0);
}

/**
 * Daglig lagring (pg_cron, se 33_delte_kurser.sql): henter alle aksjer
 * i aksjelisten, konkurransen og komiteens portefølje, også dem ingen
 * har sett på. Da er ingen lagret kurs eldre enn ett døgn.
 */
async function hentAlleDaglig(admin: Admin): Promise<number> {
  const [a, b, c] = await Promise.all([
    admin.from("oslo_stocks").select("ticker").eq("is_active", true),
    admin.from("competition_portfolios").select("ticker"),
    admin.from("portfolio_holdings").select("ticker, holding_type"),
  ]);
  const alle = new Set<string>();
  for (const r of (a.data ?? []) as { ticker: string }[]) alle.add(r.ticker);
  for (const r of (b.data ?? []) as { ticker: string }[]) if (r.ticker !== "ASK") alle.add(r.ticker);
  for (const r of (c.data ?? []) as { ticker: string; holding_type: string }[]) if (r.holding_type === "stock") alle.add(r.ticker);
  const liste = [...alle].filter((t) => TICKER_REGEX.test(t));
  let antall = 0;
  // Små bolker, så vi ikke sender hundrevis av kall til Yahoo samtidig
  for (let i = 0; i < liste.length; i += 25) {
    const q = await hentKurser(admin, liste.slice(i, i + 25), true);
    antall += q.length;
  }
  return antall;
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Get client IP for rate limiting
    const clientIP = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || 
                     req.headers.get("x-real-ip") || 
                     "unknown";
    
    // Cleanup old rate limit records periodically
    cleanupRateLimitMap();
    
    // Check rate limit with exponential backoff
    const rateLimitResult = getRateLimitInfo(clientIP);
    if (rateLimitResult.limited) {
      console.log(`Rate limit exceeded for IP: ${clientIP}, retry after: ${rateLimitResult.retryAfter}s`);
      return new Response(
        JSON.stringify({ error: "Too many requests. Please try again later." }),
        { 
          status: 429, 
          headers: { 
            ...corsHeaders, 
            "Content-Type": "application/json",
            "Retry-After": String(rateLimitResult.retryAfter)
          } 
        }
      );
    }

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const body = await req.json().catch(() => ({}));
    const { tickers } = body;

    // Daglig lagring fra pg_cron
    const cronSecret = req.headers.get("x-cron-secret");
    if (body?.daglig === true) {
      const forventet = Deno.env.get("CRON_SECRET");
      if (!forventet || cronSecret !== forventet) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const antall = await hentAlleDaglig(supabaseAdmin);
      return new Response(JSON.stringify({ success: true, lagret: antall }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Validate tickers array exists and is an array
    if (!tickers || !Array.isArray(tickers)) {
      return new Response(
        JSON.stringify({ error: "Invalid tickers array" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Validate array length to prevent resource exhaustion
    if (tickers.length > MAX_TICKERS) {
      return new Response(
        JSON.stringify({ error: `Maximum ${MAX_TICKERS} tickers allowed per request` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (tickers.length === 0) {
      return new Response(
        JSON.stringify({ quotes: [], timestamp: new Date().toISOString() }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Validate each ticker format
    const validTickers: string[] = [];
    for (const ticker of tickers) {
      if (typeof ticker !== "string") {
        return new Response(
          JSON.stringify({ error: "All tickers must be strings" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      
      const trimmedTicker = ticker.trim().toUpperCase();
      if (!TICKER_REGEX.test(trimmedTicker)) {
        return new Response(
          JSON.stringify({ error: `Invalid ticker format: ${ticker}` }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      validTickers.push(trimmedTicker);
    }

    const validQuotes = await hentKurser(supabaseAdmin, [...new Set(validTickers)]);

    return new Response(
      JSON.stringify({ quotes: validQuotes, timestamp: new Date().toISOString() }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Error:", error);
    return new Response(
      JSON.stringify({ error: "An error occurred while fetching stock prices" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

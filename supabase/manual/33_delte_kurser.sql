-- ============================================================
-- 33_delte_kurser.sql — delte kurser og daglig lagring
-- Kjøres i Supabase SQL Editor (prosjekt nehqvobfwooyufxqbzpv).
-- Hører til stock-prices v9.
--
-- Alle besøkende deler kursene i stock_price_cache. stock-prices
-- spør Yahoo bare når en kurs er eldre enn ett minutt, og bare ett
-- kall om gangen per aksje (hentes_til). Da kan grensen per nettverk
-- heves til 120 kall i minuttet uten at Yahoo får flere oppslag.
-- Trygt å kjøre flere ganger.
-- ============================================================

-- 1) Dagsendring lagres sammen med prisen, så delte kurser er komplette
ALTER TABLE public.stock_price_cache
  ADD COLUMN IF NOT EXISTS change NUMERIC,
  ADD COLUMN IF NOT EXISTS change_percent NUMERIC,
  -- Satt mens ett kall henter kursen fra Yahoo; andre kall venter ikke,
  -- men bruker den lagrede kursen til hentingen er ferdig
  ADD COLUMN IF NOT EXISTS hentes_til TIMESTAMPTZ;

-- 2) Daglig lagring av ALLE kurser kl. 06 norsk vintertid (05 UTC),
--    også aksjer ingen har sett på. Ingen lagret kurs blir da eldre
--    enn ett døgn. (Kjøp og salg krever uansett kurser yngre enn 15 min.)
SELECT cron.unschedule('daglige-kurser')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daglige-kurser');

SELECT cron.schedule(
  'daglige-kurser',
  '0 5 * * *',
  $$
  SELECT net.http_post(
    url := 'https://nehqvobfwooyufxqbzpv.supabase.co/functions/v1/stock-prices',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', '98071ee040cc8d039124ee1d793f0b3a9d4e3558f112e2cf9e5691d4c4e27846'
    ),
    body := '{"daglig": true}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- 3) Kontroll
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'daglige-kurser';
SELECT column_name FROM information_schema.columns
WHERE table_name = 'stock_price_cache' ORDER BY ordinal_position;

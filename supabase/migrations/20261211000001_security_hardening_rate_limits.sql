-- Cinema Roulette: Distributed Postgres-backed rate limiting (atomic RPC + RLS)
-- Protects serverless instances against brute-force, scraping, room flooding, and AI quota abuse.

CREATE TABLE IF NOT EXISTS public.rate_limits (
  bucket_key text PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  reset_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rate_limits_reset_at_idx
  ON public.rate_limits (reset_at);

DROP TRIGGER IF EXISTS rate_limits_set_updated_at ON public.rate_limits;
CREATE TRIGGER rate_limits_set_updated_at
  BEFORE UPDATE ON public.rate_limits
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window_ms bigint,
  p_consume boolean DEFAULT true,
  p_reset boolean DEFAULT false
)
RETURNS TABLE (
  allowed boolean,
  current_count integer,
  remaining integer,
  retry_after_ms bigint
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text := COALESCE(NULLIF(btrim(p_bucket_key), ''), 'default');
  v_limit integer := GREATEST(1, COALESCE(p_max_attempts, 10));
  v_window_ms bigint := GREATEST(1000::bigint, COALESCE(p_window_ms, 60000::bigint));
  v_now timestamptz := now();
  v_next_reset timestamptz := v_now + ((v_window_ms::double precision / 1000.0) * interval '1 second');
  v_count integer := 0;
  v_reset_at timestamptz := v_next_reset;
  v_retry_ms bigint := 0;
BEGIN
  IF COALESCE(p_reset, false) THEN
    DELETE FROM public.rate_limits WHERE bucket_key = v_key;
    RETURN QUERY SELECT true, 0, v_limit, 0::bigint;
    RETURN;
  END IF;

  SELECT rl.count, rl.reset_at
    INTO v_count, v_reset_at
    FROM public.rate_limits AS rl
   WHERE rl.bucket_key = v_key
   FOR UPDATE;

  IF NOT FOUND THEN
    IF NOT COALESCE(p_consume, true) THEN
      RETURN QUERY SELECT true, 0, v_limit, 0::bigint;
      RETURN;
    END IF;

    LOOP
      INSERT INTO public.rate_limits (bucket_key, count, reset_at)
      VALUES (v_key, 0, v_next_reset)
      ON CONFLICT (bucket_key) DO NOTHING;

      SELECT rl.count, rl.reset_at
        INTO v_count, v_reset_at
        FROM public.rate_limits AS rl
       WHERE rl.bucket_key = v_key
       FOR UPDATE;

      EXIT WHEN FOUND;
    END LOOP;
  END IF;

  IF v_reset_at IS NULL OR v_reset_at <= v_now THEN
    IF NOT COALESCE(p_consume, true) THEN
      RETURN QUERY SELECT true, 0, v_limit, 0::bigint;
      RETURN;
    END IF;
    v_count := 0;
    v_reset_at := v_next_reset;
    UPDATE public.rate_limits
       SET count = 0,
           reset_at = v_reset_at
     WHERE bucket_key = v_key;
  END IF;

  IF v_count >= v_limit THEN
    v_retry_ms := GREATEST(
      1000::bigint,
      CEIL(EXTRACT(EPOCH FROM (v_reset_at - v_now)) * 1000.0)::bigint
    );
    RETURN QUERY SELECT false, v_count, 0, v_retry_ms;
    RETURN;
  END IF;

  IF COALESCE(p_consume, true) THEN
    v_count := v_count + 1;
    UPDATE public.rate_limits
       SET count = v_count,
           reset_at = v_reset_at
     WHERE bucket_key = v_key;
  END IF;

  -- Opportunistic bounded cleanup of expired buckets (~1% of calls)
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limits
     WHERE bucket_key IN (
       SELECT rl_old.bucket_key
         FROM public.rate_limits AS rl_old
        WHERE rl_old.reset_at <= v_now
        ORDER BY rl_old.reset_at ASC
        LIMIT 50
        FOR UPDATE SKIP LOCKED
     );
  END IF;

  RETURN QUERY SELECT true, v_count, GREATEST(0, v_limit - v_count), 0::bigint;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, bigint, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, bigint, boolean, boolean) TO service_role;

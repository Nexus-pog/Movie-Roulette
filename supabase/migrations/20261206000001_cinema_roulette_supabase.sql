-- Cinema Roulette: PostgreSQL schema, explicit privileges, and RLS policies
-- Review Focus: RLS + REVOKE/GRANT least-privilege isolation

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- 1. Shared cluster KV store (community state, recommendations, cluster HMAC secret)
CREATE TABLE IF NOT EXISTS public.app_kv (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS app_kv_set_updated_at ON public.app_kv;
CREATE TRIGGER app_kv_set_updated_at
  BEFORE UPDATE ON public.app_kv
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.app_kv ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_kv FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_kv TO service_role;

-- 2. Custom private session vaults (Session ID + Password compatibility)
CREATE TABLE IF NOT EXISTS public.private_sessions (
  id text PRIMARY KEY,
  record jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS private_sessions_set_updated_at ON public.private_sessions;
CREATE TRIGGER private_sessions_set_updated_at
  BEFORE UPDATE ON public.private_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.private_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.private_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.private_sessions TO service_role;

-- 3. Per-user Supabase Auth watchlists & preferences
CREATE TABLE IF NOT EXISTS public.user_watchlists (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  state jsonb NOT NULL DEFAULT '{"activeQueue":[],"archived":[]}'::jsonb,
  region text NOT NULL DEFAULT 'US',
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS user_watchlists_set_updated_at ON public.user_watchlists;
CREATE TRIGGER user_watchlists_set_updated_at
  BEFORE UPDATE ON public.user_watchlists
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_watchlists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_watchlists FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_watchlists TO authenticated, service_role;

DROP POLICY IF EXISTS user_watchlists_select_own ON public.user_watchlists;
CREATE POLICY user_watchlists_select_own
  ON public.user_watchlists
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_insert_own ON public.user_watchlists;
CREATE POLICY user_watchlists_insert_own
  ON public.user_watchlists
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_update_own ON public.user_watchlists;
CREATE POLICY user_watchlists_update_own
  ON public.user_watchlists
  FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS user_watchlists_delete_own ON public.user_watchlists;
CREATE POLICY user_watchlists_delete_own
  ON public.user_watchlists
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 4. Ephemeral Live Watch Rooms (24h TTL)
CREATE TABLE IF NOT EXISTS public.watch_rooms (
  code text PRIMARY KEY,
  host_token_hash text NOT NULL,
  host_name text NOT NULL,
  topic text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{"pool":"all","types":[],"mood":null,"recommendedOnly":false}'::jsonb,
  active_spin jsonb,
  knockout jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS watch_rooms_expires_at_idx
  ON public.watch_rooms (expires_at);

DROP TRIGGER IF EXISTS watch_rooms_set_updated_at ON public.watch_rooms;
CREATE TRIGGER watch_rooms_set_updated_at
  BEFORE UPDATE ON public.watch_rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.watch_rooms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.watch_rooms FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.watch_rooms TO service_role;

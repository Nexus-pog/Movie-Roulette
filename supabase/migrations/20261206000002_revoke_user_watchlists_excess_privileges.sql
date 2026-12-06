-- Revoke excess default privileges (TRUNCATE, TRIGGER, REFERENCES) from authenticated on user_watchlists
REVOKE ALL ON public.user_watchlists FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_watchlists TO authenticated, service_role;

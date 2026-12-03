-- RLS for public.profiles. Run in the Supabase SQL editor (Dashboard -> SQL).
--
-- Why: the app has no Supabase Auth session — players are identified by Telegram initData,
-- which only our Netlify Functions can verify. For the anon key every request looks the same
-- (auth.uid() is null), so any anon policy that lets a player write "their" row lets them write
-- every row. The only safe setup is: no anon/authenticated access at all, and the server writes
-- with the service-role key (SUPABASE_SERVICE_ROLE_KEY in Netlify env), which bypasses RLS.
-- The client no longer touches this table (see useCloudSync.ts / syndicateApi.ts).

-- 1. Check what is there now:
--    select relrowsecurity from pg_class where oid = 'public.profiles'::regclass;
--    select policyname, cmd, roles, qual, with_check from pg_policies where tablename = 'profiles';

-- 2. Lock it down:
alter table public.profiles enable row level security;

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'profiles' loop
    execute format('drop policy %I on public.profiles', p.policyname);
  end loop;
end $$;

revoke all on public.profiles from anon, authenticated;

-- No policies are created on purpose: with RLS on and no policies, anon/authenticated can't
-- read or write any row; the service role still can.

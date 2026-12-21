-- Lock down the ab_* tables. The Supabase project is shared with other apps, so being signed in
-- must not be enough to read or write another app's or another person's rows.
-- Verified against live DB + app code (app.js, verify-proof): the client only SELECTs from ab_*;
-- all writes go through SECURITY DEFINER RPCs (ab_create_pact / ab_join_pact / ab_ensure_profile)
-- or the verify-proof Edge Function (service_role). Neither depends on anon/authenticated table grants.
-- Does NOT touch profiles, dreams, insights.

-- ===== Problem 1: ab_profiles readable by every logged-in user =====
-- OLD (revert with):
--   drop policy "ab profiles readable" on public.ab_profiles;
--   create policy "ab profiles readable" on public.ab_profiles for select to authenticated using (true);
-- Stranger lookup while joining goes through ab_preview_pact (SECURITY DEFINER), so no need for open reads.
drop policy "ab profiles readable" on public.ab_profiles;
create policy "ab profiles readable" on public.ab_profiles for select to authenticated
using (
  id = (select auth.uid())
  or id in (select creator from public.ab_pacts where partner = (select auth.uid()))
  or id in (select partner from public.ab_pacts where creator = (select auth.uid()))
);

-- ===== Problem 2: excessive table grants =====
-- OLD (revert with, for each of ab_checkins, ab_goals, ab_pacts, ab_profiles):
--   grant delete, insert, references, select, trigger, truncate, update on public.<t> to anon, authenticated;
revoke all on public.ab_checkins, public.ab_goals, public.ab_pacts, public.ab_profiles from anon;
revoke all on public.ab_checkins, public.ab_goals, public.ab_pacts, public.ab_profiles from authenticated;
grant select on public.ab_checkins, public.ab_goals, public.ab_pacts, public.ab_profiles to authenticated;

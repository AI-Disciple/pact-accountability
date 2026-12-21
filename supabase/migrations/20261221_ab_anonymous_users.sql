-- No-account Pact: people start as anonymous Supabase users and can add an email later.
-- 1. Every user gets a profile name, even with no email or name yet.
-- 2. People can set or change their name.
-- 3. The AI referee gets daily caps, per person and for everyone together, since new anonymous users are free to make.

create or replace function public.ab_ensure_profile() returns void
language sql security definer set search_path = '' as $$
  insert into public.ab_profiles (id, name)
  select u.id, coalesce(nullif(trim(u.raw_user_meta_data->>'display_name'), ''), nullif(trim(u.raw_user_meta_data->>'name'), ''),
                        nullif(split_part(coalesce(u.email, ''), '@', 1), ''), 'Buddy')
  from auth.users u where u.id = (select auth.uid())
  on conflict (id) do nothing;
$$;

create or replace function public.ab_set_name(p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare v text := left(trim(coalesce(p_name, '')), 40);
begin
  if (select auth.uid()) is null then raise exception 'Not signed in'; end if;
  if v = '' then raise exception 'Enter a name'; end if;
  insert into public.ab_profiles (id, name) values ((select auth.uid()), v)
  on conflict (id) do update set name = excluded.name;
end $$;
revoke execute on function public.ab_set_name(text) from public, anon;
grant execute on function public.ab_set_name(text) to authenticated;

create table if not exists private.ab_referee_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists ab_referee_usage_time_idx on private.ab_referee_usage (created_at desc);
create index if not exists ab_referee_usage_user_time_idx on private.ab_referee_usage (user_id, created_at desc);
alter table private.ab_referee_usage enable row level security;

-- Called only by the verify-proof function (service role), right before each AI check.
create or replace function public.ab_consume_referee(p_uid uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare per_user int := 8; overall int := 300; used int;
begin
  perform pg_advisory_xact_lock(hashtextextended('ab_referee', 0));
  delete from private.ab_referee_usage where created_at < now() - interval '2 days';
  select count(*) into used from private.ab_referee_usage where created_at > now() - interval '1 day';
  if used >= overall then return false; end if;
  select count(*) into used from private.ab_referee_usage where user_id = p_uid and created_at > now() - interval '1 day';
  if used >= per_user then return false; end if;
  insert into private.ab_referee_usage (user_id) values (p_uid);
  return true;
end $$;
revoke execute on function public.ab_consume_referee(uuid) from public, anon, authenticated;
grant execute on function public.ab_consume_referee(uuid) to service_role;

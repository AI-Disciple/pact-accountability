-- Pact base schema. Apply the files in supabase/migrations/ after this one; they tighten these policies.

create table public.ab_profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table public.ab_pacts (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  creator uuid not null references public.ab_profiles(id) on delete cascade,
  partner uuid references public.ab_profiles(id) on delete cascade,
  stake text not null check (char_length(stake) between 1 and 200),
  cadence text not null check (cadence in ('daily','weekly')),
  duration_days int not null check (duration_days between 1 and 365),
  allowed_misses int not null default 0 check (allowed_misses between 0 and 30),
  start_date date,
  end_date date,
  created_at timestamptz not null default now()
);
create index on public.ab_pacts (creator);
create index on public.ab_pacts (partner);

create table public.ab_goals (
  id uuid primary key default gen_random_uuid(),
  pact_id uuid not null references public.ab_pacts(id) on delete cascade,
  user_id uuid not null references public.ab_profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  proof_hint text not null check (char_length(proof_hint) between 1 and 300),
  unique (pact_id, user_id)
);
create index on public.ab_goals (user_id);

create table public.ab_checkins (
  id uuid primary key default gen_random_uuid(),
  pact_id uuid not null references public.ab_pacts(id) on delete cascade,
  user_id uuid not null references public.ab_profiles(id) on delete cascade,
  period date not null,
  image_path text not null,
  status text not null check (status in ('approved','rejected')),
  reason text,
  confidence numeric,
  created_at timestamptz not null default now(),
  unique (pact_id, user_id, period)
);
create index on public.ab_checkins (user_id);

-- profile row is created lazily (this project is shared with another app, so no trigger on auth.users)
create function public.ab_ensure_profile() returns void
language sql security definer set search_path = '' as $$
  insert into public.ab_profiles (id, name)
  select u.id, coalesce(nullif(trim(u.raw_user_meta_data->>'display_name'), ''), nullif(trim(u.raw_user_meta_data->>'name'), ''), split_part(u.email, '@', 1))
  from auth.users u where u.id = (select auth.uid())
  on conflict (id) do nothing;
$$;

create function public.ab_is_pact_member(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.ab_pacts p
                 where p.id = pid and (select auth.uid()) in (p.creator, p.partner));
$$;

alter table public.ab_profiles enable row level security;
alter table public.ab_pacts enable row level security;
alter table public.ab_goals enable row level security;
alter table public.ab_checkins enable row level security;

-- Read-only from the client. All writes go through the RPCs below or the verify-proof function.
create policy "ab profiles readable" on public.ab_profiles for select to authenticated using (true);
create policy "ab own pacts" on public.ab_pacts for select to authenticated
  using ((select auth.uid()) in (creator, partner));
create policy "ab pact goals" on public.ab_goals for select to authenticated
  using (public.ab_is_pact_member(pact_id));
create policy "ab pact checkins" on public.ab_checkins for select to authenticated
  using (public.ab_is_pact_member(pact_id));

create function public.ab_create_pact(p_stake text, p_cadence text, p_duration int, p_allowed int, p_goal text, p_hint text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  perform public.ab_ensure_profile();
  insert into public.ab_pacts (code, creator, stake, cadence, duration_days, allowed_misses)
  values (upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)), v_uid, trim(p_stake), p_cadence, p_duration, p_allowed)
  returning id into v_id;
  insert into public.ab_goals (pact_id, user_id, title, proof_hint) values (v_id, v_uid, trim(p_goal), trim(p_hint));
  return v_id;
end $$;

create function public.ab_preview_pact(p_code text)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'stake', p.stake, 'cadence', p.cadence, 'duration_days', p.duration_days,
    'allowed_misses', p.allowed_misses, 'creator_name', pr.name, 'creator_goal', g.title,
    'own', p.creator = (select auth.uid()))
  from public.ab_pacts p
  join public.ab_profiles pr on pr.id = p.creator
  join public.ab_goals g on g.pact_id = p.id and g.user_id = p.creator
  where p.code = upper(trim(p_code)) and p.partner is null and (select auth.uid()) is not null;
$$;

create function public.ab_join_pact(p_code text, p_goal text, p_hint text, p_today date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.ab_pacts; v_uid uuid := auth.uid(); v_start date;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  perform public.ab_ensure_profile();
  select * into v from public.ab_pacts where code = upper(trim(p_code)) for update;
  if v.id is null or v.partner is not null then raise exception 'This invite code is not valid anymore'; end if;
  if v.creator = v_uid then raise exception 'You cannot join your own pact'; end if;
  -- trust the client's local date only within a day of server time
  v_start := case when abs(p_today - current_date) <= 1 then p_today else current_date end;
  update public.ab_pacts set partner = v_uid, start_date = v_start, end_date = v_start + v.duration_days - 1 where id = v.id;
  insert into public.ab_goals (pact_id, user_id, title, proof_hint) values (v.id, v_uid, trim(p_goal), trim(p_hint));
  return v.id;
end $$;

revoke execute on function public.ab_create_pact, public.ab_preview_pact, public.ab_join_pact, public.ab_is_pact_member, public.ab_ensure_profile from public, anon;
grant execute on function public.ab_create_pact, public.ab_preview_pact, public.ab_join_pact, public.ab_is_pact_member, public.ab_ensure_profile to authenticated;

-- private bucket for proof photos: <pact_id>/<user_id>/<file>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ab-proofs', 'ab-proofs', false, 8388608, array['image/jpeg','image/png','image/webp']);

create policy "ab upload own proof" on storage.objects for insert to authenticated
  with check (bucket_id = 'ab-proofs'
    and (storage.foldername(name))[2] = (select auth.uid())::text
    and public.ab_is_pact_member(((storage.foldername(name))[1])::uuid));
create policy "ab view pact proofs" on storage.objects for select to authenticated
  using (bucket_id = 'ab-proofs' and public.ab_is_pact_member(((storage.foldername(name))[1])::uuid));

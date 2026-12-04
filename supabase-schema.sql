create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text unique,
  name text not null default 'Utilizador',
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

alter table public.profiles alter column email drop not null;
alter table public.profiles add column if not exists name text not null default 'Utilizador';

update public.profiles as profile
set name = coalesce(
  nullif(auth_user.raw_user_meta_data ->> 'name', ''),
  nullif(split_part(coalesce(profile.email, ''), '@', 1), ''),
  'Utilizador'
)
from auth.users as auth_user
where profile.id = auth_user.id
  and profile.name = 'Utilizador';

insert into public.profiles (id, email, name)
select
  auth_user.id,
  auth_user.email,
  coalesce(
    nullif(auth_user.raw_user_meta_data ->> 'name', ''),
    nullif(split_part(coalesce(auth_user.email, ''), '@', 1), ''),
    'Utilizador'
  )
from auth.users as auth_user
on conflict (id) do nothing;

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  phone text not null check (char_length(btrim(phone)) between 3 and 25),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.contacts add column if not exists contact_year integer;
alter table public.contacts drop constraint if exists contacts_contact_year_check;
alter table public.contacts
  add constraint contacts_contact_year_check
  check (contact_year is null or contact_year between 1 and 9999);

alter table public.contacts add column if not exists called_by_initial text;
alter table public.contacts
  add column if not exists called_by_user_id uuid;
alter table public.contacts
  add column if not exists called_by_person_id uuid;
alter table public.contacts drop constraint if exists contacts_called_by_initial_check;
alter table public.contacts
  add constraint contacts_called_by_initial_check
  check (called_by_initial is null or char_length(btrim(called_by_initial)) = 1);
alter table public.contacts
  add column if not exists observations text;
alter table public.contacts drop constraint if exists contacts_observations_length_check;
alter table public.contacts
  add constraint contacts_observations_length_check
  check (observations is null or char_length(observations) <= 2000);
alter table public.contacts
  add column if not exists attendance_vote text;
alter table public.contacts
  add column if not exists attendance_voted_by uuid;
alter table public.contacts drop constraint if exists contacts_attendance_vote_check;
alter table public.contacts
  add constraint contacts_attendance_vote_check
  check (attendance_vote is null or attendance_vote in ('going', 'not_going'));
alter table public.contacts drop constraint if exists contacts_attendance_vote_owner_check;
alter table public.contacts
  add constraint contacts_attendance_vote_owner_check
  check (attendance_vote is null or attendance_voted_by is not null);
alter table public.contacts
  add column if not exists call_outcome text;
alter table public.contacts
  add column if not exists call_outcome_at timestamptz;
alter table public.contacts
  add column if not exists call_outcome_by uuid;
alter table public.contacts
  add column if not exists unanswered_call_streak integer not null default 0;
alter table public.contacts drop constraint if exists contacts_unanswered_call_streak_check;
alter table public.contacts
  add constraint contacts_unanswered_call_streak_check
  check (unanswered_call_streak between 0 and 3);
alter table public.contacts drop constraint if exists contacts_call_outcome_check;
alter table public.contacts
  add constraint contacts_call_outcome_check
  check (call_outcome is null or call_outcome in ('answered', 'no_answer'));
alter table public.contacts drop constraint if exists contacts_call_outcome_owner_check;
alter table public.contacts
  add constraint contacts_call_outcome_owner_check
  check (
    (call_outcome is null and call_outcome_at is null and call_outcome_by is null)
    or (call_outcome is not null and call_outcome_at is not null and call_outcome_by is not null)
  );

create table if not exists public.call_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  contact_id uuid references public.contacts (id) on delete set null,
  contact_name text not null check (char_length(btrim(contact_name)) between 1 and 60),
  phone text not null check (char_length(btrim(phone)) between 3 and 25),
  attempted_at timestamptz not null default now(),
  outcome text not null default 'calling' check (outcome in ('calling', 'answered', 'no_answer')),
  reminder_at timestamptz,
  reminder_completed_at timestamptz,
  note text,
  check ((outcome = 'no_answer' and reminder_at is not null) or (outcome <> 'no_answer' and reminder_at is null)),
  check (reminder_completed_at is null or outcome = 'no_answer')
);

with recent_outcomes as (
  select distinct on (contact_id)
    contact_id,
    outcome,
    attempted_at,
    user_id
  from public.call_logs
  where contact_id is not null
    and outcome in ('answered', 'no_answer')
    and attempted_at >= pg_catalog.clock_timestamp() - interval '30 days'
  order by contact_id, attempted_at desc, id desc
)
update public.contacts as contact
set call_outcome = recent.outcome,
    call_outcome_at = recent.attempted_at,
    call_outcome_by = recent.user_id
from recent_outcomes as recent
where contact.id = recent.contact_id
  and contact.call_outcome is null;

update public.contacts
set unanswered_call_streak = 1
where unanswered_call_streak = 0
  and call_outcome = 'no_answer'
  and call_outcome_at >= pg_catalog.clock_timestamp() - interval '30 days';

alter table public.profiles enable row level security;
alter table public.contacts enable row level security;
alter table public.call_logs enable row level security;

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
revoke all on public.contacts from anon, authenticated;
grant select, insert, update, delete on public.contacts to authenticated;
revoke all on public.call_logs from anon, authenticated;
grant select on public.call_logs to authenticated;
grant insert (user_id, contact_id, contact_name, phone) on public.call_logs to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

drop policy if exists "Users can read their own profile and admins can read all" on public.profiles;
create policy "Users can read their own profile and admins can read all"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "Authenticated users can read contacts" on public.contacts;
create policy "Authenticated users can read contacts"
  on public.contacts for select to authenticated
  using (
    exists (
      select 1
      from public.profiles
      where id = (select auth.uid())
        and email is not null
    )
  );

drop policy if exists "Admins can add contacts" on public.contacts;
create policy "Admins can add contacts"
  on public.contacts for insert to authenticated
  with check ((select public.is_admin()));

drop policy if exists "Admins can edit contacts" on public.contacts;
create policy "Admins can edit contacts"
  on public.contacts for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

drop policy if exists "Admins can delete contacts" on public.contacts;
create policy "Admins can delete contacts"
  on public.contacts for delete to authenticated
  using ((select public.is_admin()));

drop policy if exists "Users can read their own call history" on public.call_logs;
create policy "Users can read their own call history"
  on public.call_logs for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.profiles
      where id = (select auth.uid())
        and email is not null
    )
  );

drop policy if exists "Users can record their own call attempts" on public.call_logs;
create policy "Users can record their own call attempts"
  on public.call_logs for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.profiles
      where id = (select auth.uid())
        and email is not null
    )
    and outcome = 'calling'
    and reminder_at is null
    and reminder_completed_at is null
  );

create or replace function public.sync_auth_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    new.email,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'name', ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'Utilizador'
    )
  )
  on conflict (id) do update
  set email = excluded.email,
      name = excluded.name;
  return new;
end;
$$;

revoke all on function public.sync_auth_user_profile() from public, anon, authenticated;

drop trigger if exists sync_auth_user_profile on auth.users;
create trigger sync_auth_user_profile
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function public.sync_auth_user_profile();

create or replace function public.admin_set_user_role(target_user_id uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if new_role not in ('user', 'admin') then
    raise exception 'Invalid role';
  end if;

  if target_user_id = auth.uid() then
    raise exception 'Administrators cannot change their own role';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(78112026);

  if new_role = 'user' and exists (
    select 1 from public.profiles where id = target_user_id and role = 'admin'
  ) and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'The last administrator cannot be demoted';
  end if;

  update public.profiles
  set role = new_role
  where id = target_user_id;

  if not found then
    raise exception 'Account not found';
  end if;
end;
$$;

revoke all on function public.admin_set_user_role(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_user_role(uuid, text) to authenticated;

drop function if exists public.set_call_outcome(uuid, text);
drop function if exists public.set_call_outcome(uuid, text, text);

create or replace function public.refresh_call_history_window()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  history_cutoff timestamptz := pg_catalog.clock_timestamp() - interval '30 days';
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and email is not null
  ) then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  delete from public.call_logs
  where attempted_at < history_cutoff;

  update public.contacts
  set call_outcome = null,
      call_outcome_at = null,
      call_outcome_by = null,
      unanswered_call_streak = case
        when unanswered_call_streak >= 3 then 3
        else 0
      end
  where call_outcome_at < history_cutoff;
end;
$$;

revoke all on function public.refresh_call_history_window() from public, anon, authenticated;
grant execute on function public.refresh_call_history_window() to authenticated;

create or replace function public.set_contact_call_outcome(
  target_contact_id uuid,
  call_outcome text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_call_id uuid;
  target_attempted_at timestamptz;
  existing_call_outcome text;
  existing_call_outcome_at timestamptz;
  existing_unanswered_call_streak integer;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and email is not null
  ) then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if call_outcome is distinct from 'no_answer' then
    raise exception 'Invalid call outcome';
  end if;

  select contact.call_outcome, contact.call_outcome_at, contact.unanswered_call_streak
  into existing_call_outcome, existing_call_outcome_at, existing_unanswered_call_streak
  from public.contacts as contact
  where contact.id = target_contact_id
  for update;

  if not found then
    raise exception 'Contact not found';
  end if;

  select log.id, log.attempted_at
  into target_call_id, target_attempted_at
  from public.call_logs as log
  where log.user_id = (select auth.uid())
    and log.contact_id = target_contact_id
    and log.outcome = 'calling'
    and log.attempted_at >= pg_catalog.clock_timestamp() - interval '30 days'
  order by log.attempted_at desc, log.id desc
  limit 1
  for update;

  if target_call_id is null then
    raise exception 'Call not found or already updated';
  end if;

  update public.call_logs
  set outcome = 'no_answer',
      reminder_at = pg_catalog.clock_timestamp() + interval '15 minutes',
      reminder_completed_at = null,
      note = 'Não atendeu. Lembrete para voltar a ligar em 15 minutos.'
  where id = target_call_id
    and user_id = (select auth.uid())
    and outcome = 'calling';

  if not found then
    raise exception 'Call not found or already updated';
  end if;

  update public.contacts
  set call_outcome = 'no_answer',
      call_outcome_at = target_attempted_at,
      call_outcome_by = (select auth.uid()),
      unanswered_call_streak = case
        when existing_call_outcome = 'no_answer'
          and existing_call_outcome_at >= pg_catalog.clock_timestamp() - interval '30 days'
          then case
            when existing_unanswered_call_streak >= 2 then 3
            else existing_unanswered_call_streak + 1
          end
        when existing_unanswered_call_streak >= 3 then 3
        else 1
      end
  where id = target_contact_id;

  if not found then
    raise exception 'Contact not found';
  end if;
end;
$$;

revoke all on function public.set_contact_call_outcome(uuid, text) from public, anon, authenticated;
grant execute on function public.set_contact_call_outcome(uuid, text) to authenticated;

create or replace function public.acknowledge_contact_sms_suggestion(target_contact_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and email is not null
  ) then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  update public.contacts
  set unanswered_call_streak = 0
  where id = target_contact_id;

  if not found then
    raise exception 'Contact not found';
  end if;
end;
$$;

revoke all on function public.acknowledge_contact_sms_suggestion(uuid) from public, anon, authenticated;
grant execute on function public.acknowledge_contact_sms_suggestion(uuid) to authenticated;

drop function if exists public.set_contact_call_mark(uuid, boolean);

create or replace function public.get_callers()
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.id, profile.name
  from public.profiles as profile
  where (select auth.uid()) is not null
    and profile.email is not null
    and profile.role = 'user'
  order by profile.name;
$$;

revoke all on function public.get_callers() from public, anon, authenticated;
grant execute on function public.get_callers() to authenticated;

create or replace function public.set_contact_call_mark(
  target_contact_id uuid,
  is_called boolean,
  selected_caller_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_initial text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if is_called is null then
    raise exception 'Invalid call mark';
  end if;

  if is_called then
    select pg_catalog.upper(
      pg_catalog.left(coalesce(nullif(pg_catalog.btrim(profile.name), ''), 'U'), 1)
    )
    into caller_initial
    from public.profiles as profile
    where profile.id = selected_caller_id
      and profile.email is not null;

    if selected_caller_id is null or caller_initial is null then
      raise exception 'Invalid caller';
    end if;

    update public.contacts
    set called_by_initial = caller_initial,
        called_by_person_id = selected_caller_id,
        called_by_user_id = (select auth.uid())
    where id = target_contact_id
      and (
        called_by_initial is null
        or called_by_user_id = (select auth.uid())
      );
  else
    update public.contacts
    set called_by_initial = null,
        called_by_person_id = null,
        called_by_user_id = null
    where id = target_contact_id
      and called_by_user_id = (select auth.uid());
  end if;

  if not found then
    if exists (select 1 from public.contacts where id = target_contact_id) then
      raise exception 'Call mark belongs to another user' using errcode = '42501';
    end if;
    raise exception 'Contact not found';
  end if;
end;
$$;

revoke all on function public.set_contact_call_mark(uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.set_contact_call_mark(uuid, boolean, uuid) to authenticated;

create or replace function public.set_contact_observation(
  target_contact_id uuid,
  contact_observation text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and email is not null
  ) then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if contact_observation is not null and pg_catalog.char_length(contact_observation) > 2000 then
    raise exception 'Observation is too long';
  end if;

  update public.contacts
  set observations = nullif(pg_catalog.btrim(contact_observation), '')
  where id = target_contact_id;

  if not found then
    raise exception 'Contact not found';
  end if;
end;
$$;

revoke all on function public.set_contact_observation(uuid, text) from public, anon, authenticated;
grant execute on function public.set_contact_observation(uuid, text) to authenticated;

create or replace function public.set_contact_attendance_vote(
  target_contact_id uuid,
  new_vote text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if new_vote is not null and new_vote not in ('going', 'not_going') then
    raise exception 'Invalid attendance vote';
  end if;

  update public.contacts
  set attendance_vote = new_vote,
      attendance_voted_by = case
        when new_vote is null then attendance_voted_by
        else (select auth.uid())
      end
  where id = target_contact_id
    and (
      attendance_voted_by is null
      or attendance_voted_by = (select auth.uid())
    );

  if not found then
    if exists (select 1 from public.contacts where id = target_contact_id) then
      raise exception 'Attendance vote belongs to another user' using errcode = '42501';
    end if;
    raise exception 'Contact not found';
  end if;
end;
$$;

revoke all on function public.set_contact_attendance_vote(uuid, text) from public, anon, authenticated;
grant execute on function public.set_contact_attendance_vote(uuid, text) to authenticated;

create or replace function public.complete_call_reminder(target_call_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  update public.call_logs
  set reminder_completed_at = pg_catalog.clock_timestamp()
  where id = target_call_id
    and user_id = (select auth.uid())
    and outcome = 'no_answer'
    and reminder_completed_at is null;

  if not found then
    raise exception 'Pending reminder not found';
  end if;
end;
$$;

revoke all on function public.complete_call_reminder(uuid) from public, anon, authenticated;
grant execute on function public.complete_call_reminder(uuid) to authenticated;

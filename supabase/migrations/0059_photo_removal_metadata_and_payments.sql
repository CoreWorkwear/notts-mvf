-- ============================================================================
-- Migration 0059: photo removal, contact details out of the login token, and
-- who may read the old subs tick-list (December 2026 review)
-- ----------------------------------------------------------------------------
-- Run in the Supabase SQL Editor AFTER 0058, then run supabase/tests/rls_test.sql
-- (T47-T49 cover this file). Deploy admin-delete-player from the same commit:
-- it is what removes a deleted player's photo files.
--
-- It is one transaction: if any statement is refused, nothing is applied.
--
-- Sections:
--   A  storage: a member may remove files from their OWN players/<uid>/ folder
--   B  auth: phone and date of birth are taken out of the login metadata
--   C  payments: a member reads their own rows, a manager reads the club's
--
-- A) WHY. The media bucket is public, so a file stays downloadable at its URL
--    for as long as the object exists. Nothing ever removed one: a deleted
--    player's headshot stayed on the internet, and so did every headshot a
--    player had replaced. The app now removes the replaced file
--    (src/lib/storage.js) and admin-delete-player removes the folder. Managers
--    could always delete (media_admin_delete); a player had no delete policy
--    at all, so their own replaced photo could not be cleared. This adds
--    exactly that, held to their own folder. It carries no approval term of
--    its own: a delete can only address rows the caller can SELECT, and
--    media_public_read (0039) already limits that to signed-off members.
--
-- B) WHY. Both sign-up paths hand phone (and, from Players, date of birth) to
--    Supabase Auth as user metadata, because with email confirmation on there
--    is no session to write profile_private with. handle_new_user copies them
--    into profile_private, but the copy in auth.users stayed, and Auth puts
--    user metadata into EVERY access token. So a member's phone number and
--    date of birth sat in localStorage and went out with every request and to
--    every Edge Function. profile_private is where they belong (self or
--    manager, 0033); the token never needed them.
--    Three parts: the trigger strips them once copied; a second trigger keeps
--    them out if anything writes the metadata again (a repeat sign-up, a
--    client calling auth.updateUser); and the rows that already hold them are
--    cleaned. Existing tokens lose the two fields at their next refresh
--    (within the hour).
--    Both runtime paths are guarded so they can never fail a sign-up or a
--    sign-in: if the strip is refused it is skipped with a WARNING. The
--    one-off clean-up below is NOT guarded, on purpose: if this project does
--    not let postgres update auth.users, this migration should say so loudly
--    here rather than leave the data where it is.
--
-- C) WHY. payments (the pre-ledger "paid / not paid" tick per fixture) was
--    readable by every signed-off member, supporters included, though only a
--    manager's screen ever shows it (WhosInSheet). The ledger that replaces it
--    is own-account-or-manager (0045); this brings the old table into line.
--    Still club-scoped through the fixture, as before.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- A) Storage: remove your own files.
-- ---------------------------------------------------------------------------
drop policy if exists media_players_folder_delete on storage.objects;
create policy media_players_folder_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = 'players'
    and (storage.foldername(name))[2] = (select auth.uid())::text
  );

-- ---------------------------------------------------------------------------
-- B) Phone and date of birth do not live in the login metadata.
-- ---------------------------------------------------------------------------
-- Body identical to 0034 apart from the marked block at the end.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_club_id uuid; v_team_id uuid;
  v_is_player boolean := coalesce((new.raw_user_meta_data->>'is_player')::boolean, true);
  v_requested text[] := coalesce(
    (select array_agg(value) from jsonb_array_elements_text(new.raw_user_meta_data->'teams')), '{}');
begin
  select id into v_club_id from clubs order by created_at limit 1;
  insert into profiles (id, club_id, first_name, last_name, positions, preferred,
                        role, active, approved, is_player, requested_teams)
  values (new.id, v_club_id,
    new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'last_name',
    coalesce((select array_agg(value) from jsonb_array_elements_text(new.raw_user_meta_data->'positions')), '{}'),
    nullif(new.raw_user_meta_data->>'preferred',''),
    'player', true, false, v_is_player,
    case when v_is_player then v_requested else '{}'::text[] end);  -- forced: player / active / PENDING
  insert into profile_private (profile_id, email, phone, dob)
  values (new.id, new.email, new.raw_user_meta_data->>'phone',
    nullif(new.raw_user_meta_data->>'dob','')::date);
  -- Squad membership is NOT self-service. Everyone starts in the reserves; the
  -- manager moves them up. (Was: a loop granting every key in the metadata.)
  if v_is_player then
    select id into v_team_id from teams where club_id = v_club_id and key = 'community';
    if v_team_id is not null then
      insert into team_memberships (profile_id, team_id) values (new.id, v_team_id) on conflict do nothing;
    end if;
  end if;

  -- 0059: the two private fields are now in profile_private; take them out of
  -- the metadata, which is copied into every access token. Guarded: a refusal
  -- here must never cost anyone their sign-up.
  if new.raw_user_meta_data ?| array['phone', 'dob'] then
    begin
      update auth.users
         set raw_user_meta_data = raw_user_meta_data - 'phone' - 'dob'
       where id = new.id;
    exception when others then
      raise warning 'handle_new_user: could not strip phone/dob from the metadata of % (%)', new.id, sqlerrm;
    end;
  end if;
  return new;
end; $function$;

-- Keep them out afterwards too. Fires only when a statement sets the metadata
-- column (never on a plain sign-in), runs as whoever is writing, and needs no
-- privilege of its own.
create or replace function public.strip_private_user_metadata()
returns trigger
language plpgsql
set search_path = pg_catalog
as $function$
begin
  begin
    if new.raw_user_meta_data ?| array['phone', 'dob'] then
      new.raw_user_meta_data := new.raw_user_meta_data - 'phone' - 'dob';
    end if;
  exception when others then
    raise warning 'strip_private_user_metadata: skipped for % (%)', new.id, sqlerrm;
  end;
  return new;
end; $function$;
revoke all on function public.strip_private_user_metadata() from public, anon, authenticated;

drop trigger if exists strip_private_user_metadata on auth.users;
create trigger strip_private_user_metadata
  before update of raw_user_meta_data on auth.users
  for each row execute function public.strip_private_user_metadata();

-- The accounts that already carry them. Only after checking nothing would be
-- lost: every phone in the metadata must already be in profile_private (it is
-- written there in the same transaction that created the account, and edited
-- there ever since, so the metadata copy is at best a stale duplicate).
do $$
declare n_missing int; n int;
begin
  select count(*) into n_missing
    from auth.users u
    left join public.profile_private pp on pp.profile_id = u.id
   where coalesce(u.raw_user_meta_data->>'phone', '') <> ''
     and exists (select 1 from public.profiles p where p.id = u.id)
     and pp.profile_id is null;
  if n_missing > 0 then
    raise exception '0059: % account(s) have a phone in their login metadata but no profile_private row. Nothing was changed; look at them before re-running.', n_missing;
  end if;

  update auth.users
     set raw_user_meta_data = raw_user_meta_data - 'phone' - 'dob'
   where raw_user_meta_data ?| array['phone', 'dob'];
  get diagnostics n = row_count;
  raise notice '0059: phone/date of birth removed from the login metadata of % account(s)', n;
end $$;

-- ---------------------------------------------------------------------------
-- C) payments: your own rows, or the club's if you are a manager.
-- ---------------------------------------------------------------------------
alter policy payments_select on public.payments
  using (
    exists (select 1 from public.fixtures f
             where f.id = payments.fixture_id and f.club_id = (select current_club_id()))
    and (profile_id = (select auth.uid()) or (select is_admin(auth.uid())))
  );

commit;

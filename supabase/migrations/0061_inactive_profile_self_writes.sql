-- ============================================================================
-- Migration 0061: inactive accounts cannot write profile or private PII
-- ----------------------------------------------------------------------------
-- Removed accounts deliberately retain own-row reads so the holding screen can
-- explain their state (0039), but a retained Auth session must not remain a
-- write credential. Keep active self-service and same-club manager edits while
-- adding the missing lifecycle check to every self-write branch.
-- ============================================================================

begin;

-- The row's active flag is available directly here, avoiding a recursive
-- profiles lookup. The BEFORE trigger still freezes lifecycle columns for
-- ordinary members, and managers retain their same-club administration path.
alter policy profiles_update on public.profiles
  using (((id = (select auth.uid())) and active)
         or ((select is_admin(auth.uid())) and club_id = (select current_club_id())))
  with check (((id = (select auth.uid())) and active)
              or ((select is_admin(auth.uid())) and club_id = (select current_club_id())));

-- profiles_select intentionally exposes an account's own profile even while it
-- is pending or inactive. These self-scoped EXISTS checks can therefore test
-- active without weakening RLS or requiring approval; pending active accounts
-- keep the existing write behavior.
alter policy profile_private_insert on public.profile_private
  with check (((profile_id = (select auth.uid()))
               and exists (select 1 from public.profiles p
                           where p.id = profile_private.profile_id
                             and p.active))
              or ((select is_admin(auth.uid()))
                  and exists (select 1 from public.profiles p
                              where p.id = profile_private.profile_id
                                and p.club_id = (select current_club_id()))));

alter policy profile_private_update on public.profile_private
  using (((profile_id = (select auth.uid()))
          and exists (select 1 from public.profiles p
                      where p.id = profile_private.profile_id
                        and p.active))
         or ((select is_admin(auth.uid()))
             and exists (select 1 from public.profiles p
                         where p.id = profile_private.profile_id
                           and p.club_id = (select current_club_id()))))
  with check (((profile_id = (select auth.uid()))
               and exists (select 1 from public.profiles p
                           where p.id = profile_private.profile_id
                             and p.active))
              or ((select is_admin(auth.uid()))
                  and exists (select 1 from public.profiles p
                              where p.id = profile_private.profile_id
                                and p.club_id = (select current_club_id()))));

commit;

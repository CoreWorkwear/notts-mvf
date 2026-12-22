-- ============================================================================
-- Migration 0062: an account set to Inactive cannot change its own details
-- (NOT-53)
-- ----------------------------------------------------------------------------
-- Run in the Supabase SQL Editor AFTER 0060, then run supabase/tests/rls_test.sql
-- (T52 covers this file). There is no 0061 in this folder: the club website's
-- own schema used that number. So did GitHub PR 9, an earlier draft of this
-- change that was never merged. Do not run that one.
-- One transaction: if any statement is refused, nothing is applied.
-- Safe to run before the app build that goes with it. Nobody active notices.
-- Until the new build reaches a phone, someone Inactive who saves is refused in
-- the database's own words and stays on the form.
--
-- WHY. Setting someone to Inactive does not end their sign-in, and 0039 lets
-- them go on reading their own record so the app can say where they stand. The
-- own-record half of these three rules never asked whether the account was
-- still active, so it let them go on changing that record too: the name and
-- photo the whole club sees on past results and line-ups, and the contact
-- details managers rely on. Now it asks. The managers' half of each rule is
-- unchanged, word for word, so Players still edits, removes and brings back.
--
-- WITH CHECK, NOT USING. A row that USING filters out is a silent zero-row
-- success, and the app would close the form as if it had saved. A failing
-- WITH CHECK raises 42501, which the app can report (same reasoning as 0034).
-- USING is set again below exactly as 0037 and 0033 left it, so this file
-- settles both halves whatever was run before it. PR 9 changed that half too.
--
-- ACTIVE, NOT SIGNED OFF. Someone waiting for sign-off is active and keeps
-- what they had. current_club_id() would have been shorter and would have shut
-- them out.
--
-- KEEP active IN protect_profile_columns. On profiles, `active` below is the
-- row being written. That trigger (0037) puts the stored value back before this
-- rule is checked, which is what stops someone sending active = true along with
-- a new name. T52 tries it; src/security.test.js watches the line in CI.
--
-- UNDO (puts back 0037 and 0033):
--   begin;
--   alter policy profiles_update on public.profiles
--     with check ((id = (select auth.uid()))
--                 or ((select is_admin(auth.uid())) and club_id = (select current_club_id())));
--   alter policy profile_private_insert on public.profile_private
--     with check ((profile_id = (select auth.uid()))
--                 or ((select is_admin(auth.uid()))
--                     and exists (select 1 from public.profiles p
--                                 where p.id = profile_private.profile_id
--                                   and p.club_id = (select current_club_id()))));
--   alter policy profile_private_update on public.profile_private
--     with check ((profile_id = (select auth.uid()))
--                 or ((select is_admin(auth.uid()))
--                     and exists (select 1 from public.profiles p
--                                 where p.id = profile_private.profile_id
--                                   and p.club_id = (select current_club_id()))));
--   commit;
-- ============================================================================

begin;

alter policy profiles_update on public.profiles
  using ((id = (select auth.uid()))
         or ((select is_admin(auth.uid())) and club_id = (select current_club_id())))
  with check (((id = (select auth.uid())) and active)
              or ((select is_admin(auth.uid())) and club_id = (select current_club_id())));

-- profile_private has no active column, so these two look it up. An account can
-- always read its own profile (0039), so the lookup works for everyone.
alter policy profile_private_insert on public.profile_private
  with check (((profile_id = (select auth.uid()))
               and exists (select 1 from public.profiles me
                           where me.id = (select auth.uid())
                             and me.active))
              or ((select is_admin(auth.uid()))
                  and exists (select 1 from public.profiles p
                              where p.id = profile_private.profile_id
                                and p.club_id = (select current_club_id()))));

alter policy profile_private_update on public.profile_private
  using ((profile_id = (select auth.uid()))
         or ((select is_admin(auth.uid()))
             and exists (select 1 from public.profiles p
                         where p.id = profile_private.profile_id
                           and p.club_id = (select current_club_id()))))
  with check (((profile_id = (select auth.uid()))
               and exists (select 1 from public.profiles me
                           where me.id = (select auth.uid())
                             and me.active))
              or ((select is_admin(auth.uid()))
                  and exists (select 1 from public.profiles p
                              where p.id = profile_private.profile_id
                                and p.club_id = (select current_club_id()))));

commit;

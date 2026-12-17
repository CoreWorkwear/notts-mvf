-- ============================================================================
-- Migration 0060: definer functions search pg_temp LAST, and fixtures.w3w has
-- a length ceiling (December 2026 review, the low-priority database items)
-- ----------------------------------------------------------------------------
-- Run in the Supabase SQL Editor AFTER 0059, then run supabase/tests/rls_test.sql
-- (T50 and T51 cover this file). No app or Edge Function change depends on it.
-- One transaction: if any statement is refused, nothing is applied.
--
-- A) WHY. Every function in public pins its search_path (0032 finished that),
--    but none of them names pg_temp. When pg_temp is not in the list Postgres
--    searches it FIRST for tables, ahead of everything that is. For a
--    SECURITY DEFINER function that is the one remaining way an unqualified
--    name such as `profiles` could be made to mean something else: a session
--    that could create a temporary table of that name would have the function
--    read ITS table with the owner's rights. Nothing reachable through the
--    API can create a temporary table today, so this closes a door that is
--    not currently open; it is the form the Postgres manual asks for
--    ("Writing SECURITY DEFINER Functions Safely"), and it costs nothing.
--
--    Done over the catalogue rather than by listing 79 signatures, so it
--    cannot miss one and has nothing to keep in step: every function in
--    public that sets a search_path without pg_temp gets the same path with
--    pg_temp appended. Bodies, owners and grants are untouched (ALTER FUNCTION
--    ... SET changes only the setting). A function created later should end
--    its search_path with pg_temp; T50 fails if a definer function does not.
--
-- B) WHY. fixtures.w3w (the what3words address a manager types for a ground)
--    had no limit at all, where training_sessions.w3w is held to 120 (0044).
--    Same ceiling here. NOT VALID: existing rows are not re-checked, new and
--    changed ones are. The app now also encodes the value into its link
--    (src/lib/maps.js w3wUrl) instead of pasting it into the path.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- A) pg_temp last, for every function in public that pins a search_path.
-- ---------------------------------------------------------------------------
do $$
declare
  f record; current_path text; n int := 0;
begin
  for f in
    select p.oid::regprocedure as sig, p.proconfig
      from pg_proc p
      join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.prokind = 'f' and p.proconfig is not null
  loop
    select substr(c, length('search_path=') + 1) into current_path
      from unnest(f.proconfig) as c
     where c like 'search_path=%';
    continue when current_path is null;
    continue when current_path ~ '(^|,)\s*"?pg_temp"?\s*(,|$)';
    -- An empty path is stored as "" and needs no pg_temp ahead of it.
    execute format('alter function %s set search_path = %s', f.sig,
                   case when btrim(current_path) in ('', '""') then 'pg_temp' else current_path || ', pg_temp' end);
    n := n + 1;
  end loop;
  raise notice '0060: pg_temp moved to the end of the search_path of % function(s)', n;
end $$;

-- ---------------------------------------------------------------------------
-- B) fixtures.w3w: the same 120-character ceiling as training_sessions.w3w.
-- ---------------------------------------------------------------------------
alter table public.fixtures drop constraint if exists fixtures_w3w_length;
alter table public.fixtures
  add constraint fixtures_w3w_length check (w3w is null or length(w3w) <= 120) not valid;

commit;

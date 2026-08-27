-- ============================================================================
-- LUDUZO — 0000b GRANTS: base privileges for the Supabase-shaped roles.
--
-- Runs AFTER each migration batch, because GRANT ... ON ALL TABLES only affects
-- tables that already exist. The ALTER DEFAULT PRIVILEGES lines cover tables
-- created later in the same session by the same role, but not ones created by a
-- different role — so re-running this file after a migration batch is the
-- reliable path, and it is idempotent.
--
-- WHY GRANT SO BROADLY. This mirrors Supabase's model exactly: GRANT is open and
-- ROW LEVEL SECURITY is what actually restricts. The 132 policies were written,
-- and verified live, against that model. Tightening GRANT here would change the
-- security model the probes validated, and a probe that passes against different
-- privileges than production has proved nothing.
--
-- Governed by: docs/HETZNER-MIGRATION-PLAN.md §6 · ThinkerThinker A12.
-- ============================================================================

grant usage on schema public to anon, authenticated, service_role;

grant all on all tables    in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;

alter default privileges in schema public
  grant all on tables    to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on functions to anon, authenticated, service_role;

-- auth.uid() must be callable by every role, or every policy errors instead of
-- evaluating. The schema itself is NOT granted — only this one function.
grant usage   on schema   auth       to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
revoke all    on          auth.users from anon, authenticated;

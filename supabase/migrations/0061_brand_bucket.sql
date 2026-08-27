-- ============================================================================
-- LUDUZO — 0061 REPLACED 2026-08-27 (Supabase -> Hetzner migration).
--
-- The whole of this migration was Supabase Storage: a public 'brand' bucket and
-- two policies on storage.objects, which do not exist on our own PostgreSQL.
--
-- THE RULES IT ENCODED, which docs/HETZNER-MIGRATION-PLAN.md §8 must reproduce:
--
--   path convention   brand/<organization_id>/logo-*.<ext>
--   read              PUBLIC, no session — member apps render the logo
--                     unauthenticated, so this is an nginx alias, not a handler
--   write/delete      owner | admin of that org
--                        -> auth_org_ids_for_roles(array['owner','admin']::app_role[])
--
-- Kept as a numbered no-op rather than deleted: removing a file from the middle
-- of an applied sequence makes every later record ambiguous, and the runner
-- tracks filenames. A12 — safe to re-run, and this does nothing at all.
-- ============================================================================

select 1;

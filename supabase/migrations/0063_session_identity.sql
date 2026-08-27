-- ============================================================================
-- LUDUZO — 0063: resolve a session to id AND email in one call.
--
-- WHY THIS EXISTS. The Supabase user object carried an email, and three places
-- read it: the dashboard greeting, the member portal header, and — the one that
-- matters — the member's own DATA EXPORT, which writes `account_email`. The
-- replacement client returned only an id, so the greeting fell back to a literal
-- "There" and the export would have shipped a blank field.
--
-- Found by auditing the whole build after a screenshot showed "Good morning,
-- There". One visible cosmetic symptom, two silent ones in other modules — A21:
-- audit ACROSS modules, because the same cause surfaces differently in each.
--
-- auth.session_user is left in place and unchanged: it is the hot path for every
-- request that only needs identity, and it should stay as cheap as it is.
--
-- A12: safe to re-run.
-- ============================================================================

create or replace function auth.session_identity(p_token_hash text)
returns table (user_id uuid, email text)
language plpgsql security definer set search_path = auth, public as $$
begin
  delete from auth.sessions where expires_at < now();

  return query
  update auth.sessions s
     set last_seen_at = now()
    from auth.users u
   where s.token_hash = p_token_hash
     and s.expires_at > now()
     and u.id = s.user_id
  returning s.user_id, u.email;
end$$;

grant execute on function auth.session_identity(text) to anon, authenticated;

-- End of 0063_session_identity.sql

-- ============================================================================
-- LUDUZO — 0064 PASSWORD RESET.
--
-- The gap that stood between "works" and "ready for users": a gym owner who
-- forgot their password was locked out permanently. GoTrue used to own this and
-- nothing replaced it.
--
-- SHAPE, and why each part is the way it is:
--
--   Tokens are stored HASHED, exactly like sessions. A reset token IS a
--   credential — anyone holding one can take the account — so the table must be
--   useless to whoever reads it.
--
--   Single use. Consuming a token deletes it, in the same statement that reads
--   it, so a link cannot be replayed from a mailbox, a proxy log or a browser
--   history.
--
--   Short lived (1 hour). Long enough to walk to a computer, short enough that a
--   forgotten email in an inbox is not a standing key to the account.
--
--   Issuing NEVER reveals whether the address exists. auth.reset_request returns
--   the token when there is an account and NULL when there is not, and the
--   CALLER must send mail in the first case and stay silent in the second while
--   telling the user the same thing either way (02-BACKEND-BLUEPRINT §7: one
--   message for all failures). This is the surface where the generic message is
--   right — unlike signup, where it was a dead end.
--
--   All outstanding tokens for a user are dropped when a new one is issued and
--   when one is consumed, so a reset invalidates every earlier link.
--
--   Consuming a reset also DESTROYS EVERY SESSION for that user. If the reason
--   for the reset was that someone else had the password, leaving their sessions
--   alive would make the reset theatre.
--
-- A12: safe to re-run.
-- ============================================================================

create table if not exists auth.reset_tokens (
  token_hash text        primary key,
  user_id    uuid        not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists idx_reset_tokens_user on auth.reset_tokens(user_id);
create index if not exists idx_reset_tokens_exp  on auth.reset_tokens(expires_at);

-- Issue a reset token. Returns NULL for an unknown address — and the caller must
-- behave identically either way.
create or replace function auth.reset_request(p_email text, p_token_hash text, p_ttl interval)
returns uuid
language plpgsql security definer set search_path = auth, public as $$
declare v_user uuid;
begin
  delete from auth.reset_tokens where expires_at < now();

  select u.id into v_user from auth.users u
   where lower(u.email) = lower(trim(p_email));
  if v_user is null then
    return null;                       -- no account: the caller sends nothing
  end if;

  -- A new request invalidates every earlier link for this user.
  delete from auth.reset_tokens where user_id = v_user;

  insert into auth.reset_tokens (token_hash, user_id, expires_at)
  values (p_token_hash, v_user, now() + coalesce(p_ttl, interval '1 hour'));

  return v_user;
end$$;

-- Is this token still good? Used to decide whether to render the form at all,
-- so an expired link says so instead of failing after the user types a password.
create or replace function auth.reset_valid(p_token_hash text)
returns boolean
language sql stable security definer set search_path = auth, public as $$
  select exists (
    select 1 from auth.reset_tokens
     where token_hash = p_token_hash and expires_at > now()
  );
$$;

-- Consume: set the password, delete the token, and kill every session.
create or replace function auth.reset_consume(p_token_hash text, p_new_hash text)
returns boolean
language plpgsql security definer set search_path = auth, public as $$
declare v_user uuid;
begin
  if p_new_hash is null or length(p_new_hash) < 20 then
    raise exception 'refusing to set an implausible password hash';
  end if;

  delete from auth.reset_tokens
   where token_hash = p_token_hash and expires_at > now()
  returning user_id into v_user;

  if v_user is null then
    return false;                      -- unknown, already used, or expired
  end if;

  update auth.users
     set encrypted_password = p_new_hash, updated_at = now()
   where id = v_user;

  -- Every existing session dies. If the password was compromised, the attacker's
  -- session must not survive the recovery.
  delete from auth.sessions   where user_id = v_user;
  delete from auth.reset_tokens where user_id = v_user;

  return true;
end$$;

do $$
declare f text;
begin
  foreach f in array array[
    'auth.reset_request(text,text,interval)',
    'auth.reset_valid(text)',
    'auth.reset_consume(text,text)'
  ] loop
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end$$;

-- End of 0064_password_reset.sql

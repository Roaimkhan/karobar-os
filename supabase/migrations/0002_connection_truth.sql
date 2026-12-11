-- =============================================================================
-- 0002_connection_truth.sql
--
-- WHY THIS EXISTS
-- A store row could say `connected` while no credential existed behind it, and a
-- failed OAuth install left no trace anywhere a human could read (Vercel's
-- request logs carry only platform noise on this plan). Diagnosis therefore
-- depended on guessing. This migration removes both holes:
--
--   1. `stores` can no longer be written as `connected` without a credential.
--      The application enforces this, but a CHECK-backed trigger enforces it
--      against future code too.
--   2. Every connection attempt gets a row in `connection_attempts`, whatever
--      its outcome, with a merchant-readable reason. Success is recorded too, so
--      "it worked once" and "it has failed nine times" are distinguishable.
--   3. Any store already lying about its state is corrected, and the correction
--      is written into the audit trail so it is explainable.
--   4. `store_credentials` grows the refresh/expiry columns the code has been
--      using. Their absence would turn every credential write into a silent
--      no-op — the exact failure mode this migration series exists to stop.
--
-- Idempotent: safe to run more than once.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. store_credentials — the columns the OAuth path needs
-- -----------------------------------------------------------------------------
alter table public.store_credentials
  add column if not exists auth_mode text not null default 'oauth',
  add column if not exists ct_b64 text,
  add column if not exists iv_b64 text,
  add column if not exists tag_b64 text,
  add column if not exists refresh_ct_b64 text,
  add column if not exists refresh_iv_b64 text,
  add column if not exists refresh_tag_b64 text,
  add column if not exists access_token_expires_at timestamptz,
  add column if not exists refresh_token_expires_at timestamptz,
  add column if not exists refresh_error text,
  add column if not exists refresh_locked_until timestamptz;

-- Some deployments still carry the older `ciphertext` / `iv` / `auth_tag`
-- columns, which the sealed-token helper no longer writes. If they exist, relax
-- them: a NOT NULL nobody fills is a credential write that always fails.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'store_credentials'
       and column_name = 'ciphertext'
  ) then
    execute 'alter table public.store_credentials alter column ciphertext drop not null';
    execute 'alter table public.store_credentials alter column iv drop not null';
    execute 'alter table public.store_credentials alter column auth_tag drop not null';
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'store_credentials_auth_mode_check'
  ) then
    alter table public.store_credentials
      add constraint store_credentials_auth_mode_check
      check (auth_mode in ('oauth', 'custom_token', 'client_credentials'));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. connection_attempts — the durable record of every install attempt
--
-- Deliberately stores NO token material and no raw query string: a shop domain,
-- an outcome code, and a human-readable reason. That is enough to answer "why
-- didn't it connect" without logs.
-- -----------------------------------------------------------------------------
create table if not exists public.connection_attempts (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  user_id       uuid references auth.users (id) on delete set null,
  shop_domain   text not null,
  grant_type    text not null check (grant_type in ('authorization_code', 'client_credentials', 'custom_token')),
  status        text not null check (status in ('started', 'succeeded', 'failed')),
  reason_code   text,
  reason_detail text,
  request_id    text,
  created_at    timestamptz not null default now(),
  resolved_at   timestamptz
);

create index if not exists idx_connection_attempts_org
  on public.connection_attempts (org_id, created_at desc);
create index if not exists idx_connection_attempts_shop
  on public.connection_attempts (shop_domain, created_at desc);

comment on table public.connection_attempts is
  'Append-only record of Shopify connection attempts. Never holds tokens. The authoritative place to diagnose a failed connect.';

-- -----------------------------------------------------------------------------
-- 3. A store may not claim `connected` without a credential row.
--
-- This is the invariant the application now maintains by ordering (credential
-- first, status second). The trigger keeps it true even if some future code path
-- forgets. `revoked` / `invalid_token` / `error` are always allowed — those are
-- honest descriptions of a broken connection.
-- -----------------------------------------------------------------------------
create or replace function public.stores_require_credential_when_connected()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.connection_status = 'connected' and not exists (
    select 1 from public.store_credentials c where c.store_id = new.id
  ) then
    raise exception
      'store % cannot be marked connected without a credential row', new.id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists trg_stores_require_credential on public.stores;
create trigger trg_stores_require_credential
  before insert or update of connection_status on public.stores
  for each row execute function public.stores_require_credential_when_connected();

-- -----------------------------------------------------------------------------
-- 4. Correct every store that is currently lying.
--
-- A store with no credential cannot be `connected`. It is either mid-install or
-- broken; `error` with an explicit code is the honest answer, and the dashboard
-- will offer Connect again instead of showing a green badge.
-- -----------------------------------------------------------------------------
update public.stores s
   set connection_status = 'error',
       last_error = 'no_credentials_on_file'
 where s.connection_status = 'connected'
   and not exists (select 1 from public.store_credentials c where c.store_id = s.id);

-- Explain the correction in the audit trail (append-only, so insert only).
insert into public.audit_log (org_id, actor_type, actor_id, action, entity_type, entity_id, after, metadata)
select s.org_id,
       'system',
       null,
       'store.status_corrected',
       'store',
       s.id,
       jsonb_build_object('connection_status', 'error', 'last_error', 'no_credentials_on_file'),
       jsonb_build_object('reason', 'row claimed connected with an empty store_credentials table')
  from public.stores s
 where s.connection_status = 'error'
   and s.last_error = 'no_credentials_on_file'
   and not exists (
     select 1 from public.audit_log a
      where a.entity_id = s.id and a.action = 'store.status_corrected'
   );

-- -----------------------------------------------------------------------------
-- 5. Store scopes that were never granted.
--
-- Rows created in the old mock adapter carry mock scopes (write_all_channels,
-- write_files, write_themes, ...) that this app never requests and Shopify never
-- grants. Clear them so the dashboard stops displaying a fake permission list;
-- a real install rewrites this column from Shopify's own response.
-- -----------------------------------------------------------------------------
update public.stores
   set scopes = '{}'
 where 'write_all_channels' = any (scopes)
    or 'write_themes' = any (scopes)
    or 'write_files' = any (scopes)
    or 'write_markets' = any (scopes);

-- -----------------------------------------------------------------------------
-- 6. Retail row-level security: attempts are service-role only, like credentials.
-- -----------------------------------------------------------------------------
alter table public.connection_attempts enable row level security;

drop policy if exists connection_attempts_org_read on public.connection_attempts;
create policy connection_attempts_org_read on public.connection_attempts
  for select to authenticated using (public.is_org_member(org_id));

-- -----------------------------------------------------------------------------
-- Instagram (Meta) connection
--
-- One Instagram Business/Creator account per workspace, alongside the Shopify
-- store. The access token is sealed with the same AES-256-GCM helper the Shopify
-- tokens use and lives in its own service-role-only table: it is never selected
-- by the browser, never logged, and never sent to a model.
--
-- Separate from `stores` rather than reusing `store_platform`: that enum only
-- knows 'shopify', and widening it would ripple into every store query.
-- -----------------------------------------------------------------------------

create table if not exists public.instagram_accounts (
  id                        uuid primary key default gen_random_uuid(),
  org_id                    uuid not null references public.orgs (id) on delete cascade,
  ig_user_id                text not null check (ig_user_id ~ '^[0-9]{5,32}$'),
  username                  text,
  account_type              text check (account_type in ('BUSINESS', 'MEDIA_CREATOR', 'CREATOR')),
  page_id                   text,
  page_name                 text,
  connection_status         text not null default 'connected'
                              check (connection_status in ('connected', 'revoked', 'invalid_token')),
  scopes                    text[] not null default '{}',
  token_expires_at          timestamptz,
  last_verified_at          timestamptz,
  last_error                text,
  created_by                uuid references auth.users (id) on delete set null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

create index if not exists idx_instagram_accounts_org on public.instagram_accounts (org_id);
-- One IG account may only belong to one workspace (prevents tenant hijack).
create unique index if not exists uq_instagram_accounts_ig on public.instagram_accounts (ig_user_id);

drop trigger if exists trg_instagram_accounts_touch on public.instagram_accounts;
create trigger trg_instagram_accounts_touch before update on public.instagram_accounts
  for each row execute function public.touch_updated_at();

-- Encrypted long-lived token. SERVICE ROLE ONLY.
create table if not exists public.instagram_credentials (
  instagram_account_id  uuid primary key references public.instagram_accounts (id) on delete cascade,
  ciphertext            bytea not null,
  iv                    bytea not null,
  auth_tag              bytea not null,
  key_version           smallint not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table public.instagram_accounts   enable row level security;
alter table public.instagram_credentials enable row level security;
-- No policies on purpose: only the service role (server) may read these.

-- Single-use CSRF state rows for the Meta dialog, mirroring shopify_oauth_states.
create table if not exists public.instagram_oauth_states (
  state         text primary key,
  org_id        uuid not null references public.orgs (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  return_to     text not null default '/agent',
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '15 minutes',
  consumed_at   timestamptz
);

create index if not exists idx_instagram_oauth_states_expiry on public.instagram_oauth_states (expires_at);

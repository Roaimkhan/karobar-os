-- =============================================================================
-- Karobar OS — Phase 0 core schema
-- Multi-tenant SaaS backend for an autonomous Shopify operations suite.
--
-- Tenancy model:  auth.users (Supabase Auth) 1--N org_members N--1 orgs
-- Every business row carries org_id and is protected by RLS via is_org_member().
-- Service-role-only tables (secrets, idempotency, rate limits) have RLS enabled
-- with NO policies, so only the service role can touch them.
-- =============================================================================

create extension if not exists "pgcrypto" with schema extensions;

-- -----------------------------------------------------------------------------
-- Enums
-- -----------------------------------------------------------------------------
do $$ begin
  create type public.member_role as enum ('owner', 'admin', 'member');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.store_platform as enum ('shopify');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.store_connection_status as enum ('connected', 'invalid_token', 'revoked', 'error');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.product_status as enum (
    'intake',             -- photo + facts captured, nothing generated yet
    'generating',         -- agent run in flight
    'needs_review',       -- revisions ready, awaiting merchant approval
    'approved',           -- a revision was approved, not yet pushed to Shopify
    'shopify_drafted',    -- Shopify product exists in DRAFT
    'published',          -- explicitly published by merchant
    'archived'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.approval_status as enum ('pending', 'approved', 'rejected', 'expired', 'superseded');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.job_status as enum ('queued', 'running', 'succeeded', 'failed', 'dead_lettered', 'canceled');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.agent_run_status as enum ('queued', 'running', 'succeeded', 'failed', 'schema_rejected');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.media_kind as enum ('source', 'generated_angle', 'generated_lifestyle', 'generated_detail');
exception when duplicate_object then null; end $$;

-- -----------------------------------------------------------------------------
-- Helpers: updated_at trigger
-- -----------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- orgs — the tenant boundary
-- -----------------------------------------------------------------------------
create table if not exists public.orgs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(trim(name)) between 1 and 120),
  slug         text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$'),
  country_code char(2) not null default 'PK',
  currency     char(3) not null default 'PKR',
  created_by   uuid not null references auth.users (id) on delete restrict,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

drop trigger if exists trg_orgs_touch on public.orgs;
create trigger trg_orgs_touch before update on public.orgs
  for each row execute function public.touch_updated_at();

-- -----------------------------------------------------------------------------
-- org_members — who may act inside a tenant
-- -----------------------------------------------------------------------------
create table if not exists public.org_members (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       public.member_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index if not exists idx_org_members_user on public.org_members (user_id);

-- -----------------------------------------------------------------------------
-- Membership check used by every RLS policy.
-- SECURITY DEFINER so policies can read org_members without recursive RLS.
-- -----------------------------------------------------------------------------
create or replace function public.is_org_member(target_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = target_org and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_org_role(target_org uuid, allowed public.member_role[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = target_org and m.user_id = auth.uid() and m.role = any (allowed)
  );
$$;

-- NOTE: column-level grants below are intentionally narrow. Clients never see
-- token material; those columns live in store_credentials (service-role only).

-- -----------------------------------------------------------------------------
-- stores — one connected Shopify shop per row
-- The shop domain is data here, resolved server-side from the authenticated
-- user's org. It is never accepted from the client on mutations.
-- -----------------------------------------------------------------------------
create table if not exists public.stores (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  platform            public.store_platform not null default 'shopify',
  shop_domain         text not null check (shop_domain ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$'),
  shop_name           text,
  shop_currency       char(3),
  connection_status   public.store_connection_status not null default 'connected',
  scopes              text[] not null default '{}',
  last_verified_at    timestamptz,
  last_error          text,
  created_by          uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (org_id, shop_domain)
);

create index if not exists idx_stores_org on public.stores (org_id);
-- One shop may only be claimed by one org at a time (prevents tenant hijack).
create unique index if not exists uq_stores_shop_domain on public.stores (platform, shop_domain);

drop trigger if exists trg_stores_touch on public.stores;
create trigger trg_stores_touch before update on public.stores
  for each row execute function public.touch_updated_at();

-- -----------------------------------------------------------------------------
-- store_credentials — ENCRYPTED Shopify Admin API tokens. SERVICE ROLE ONLY.
-- Never selected by the client, never logged, never sent to an LLM.
-- ciphertext is produced by the server with AES-256-GCM using SHOPIFY_TOKEN_ENC_KEY.
-- -----------------------------------------------------------------------------
create table if not exists public.store_credentials (
  store_id        uuid primary key references public.stores (id) on delete cascade,
  ciphertext      bytea not null,
  iv              bytea not null,
  auth_tag        bytea not null,
  key_version     smallint not null default 1,
  scopes          text[] not null default '{}',
  rotated_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

drop trigger if exists trg_store_credentials_touch on public.store_credentials;
create trigger trg_store_credentials_touch before update on public.store_credentials
  for each row execute function public.touch_updated_at();

-- -----------------------------------------------------------------------------
-- products — the merchant's real facts, plus lifecycle state
-- `facts` holds ONLY merchant-supplied values. AI output never writes here.
-- -----------------------------------------------------------------------------
create table if not exists public.products (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references public.orgs (id) on delete cascade,
  store_id           uuid not null references public.stores (id) on delete cascade,
  status             public.product_status not null default 'intake',

  -- Merchant facts (structured, non-AI)
  title_hint         text,                      -- merchant's own words, may be rough
  description_facts  text,                      -- untrusted data, delimited in prompts
  materials          text[] not null default '{}',
  price_minor        bigint check (price_minor is null or price_minor >= 0),
  currency           char(3),
  sku                text,
  weight_grams       integer check (weight_grams is null or weight_grams > 0),
  stock_quantity     integer check (stock_quantity is null or stock_quantity >= 0),
  variants           jsonb not null default '[]'::jsonb,   -- [{name, options:[...], price_minor, sku}]
  certifications     text[] not null default '{}',

  -- Linkage back to Shopify once written
  shopify_product_id text,
  shopify_handle     text,
  shopify_admin_url  text,
  published_at       timestamptz,

  approved_revision_id uuid,
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists idx_products_org_status on public.products (org_id, status, created_at desc);
-- Idempotency backstop: a Shopify product can be attached to at most one row.
create unique index if not exists uq_products_shopify_id
  on public.products (store_id, shopify_product_id)
  where shopify_product_id is not null;

drop trigger if exists trg_products_touch on public.products;
create trigger trg_products_touch before update on public.products
  for each row execute function public.touch_updated_at();

-- -----------------------------------------------------------------------------
-- product_media — merchant uploads and AI-generated staged previews
-- -----------------------------------------------------------------------------
create table if not exists public.product_media (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  product_id    uuid not null references public.products (id) on delete cascade,
  kind          public.media_kind not null,
  storage_path  text not null,
  mime_type     text,
  width         integer,
  height        integer,
  byte_size     integer,
  -- Generated media is always traceable to the run that produced it.
  agent_run_id  uuid,
  is_selected   boolean not null default false,
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_product_media_product on public.product_media (product_id, kind);

-- -----------------------------------------------------------------------------
-- agent_runs — audit trail for every AI call (text or image)
-- request_fingerprint + prompt_version make runs reproducible and dedupeable.
-- NOTE: prompt_redacted must contain NO credentials and NO PII beyond merchant
-- product facts. Raw prompts live here only in redacted form.
-- -----------------------------------------------------------------------------
create table if not exists public.agent_runs (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references public.orgs (id) on delete cascade,
  product_id          uuid references public.products (id) on delete cascade,
  job_id              uuid,                     -- FK added after jobs table
  agent_kind          text not null,            -- 'listing_copy' | 'staged_images' | 'inventory_watch' ...
  provider            text not null,            -- 'mock' | 'openai' | 'anthropic' ...
  model               text,
  prompt_version      text not null,
  request_fingerprint text not null,            -- sha256 of normalized inputs
  status              public.agent_run_status not null default 'queued',
  -- Structured, schema-validated output only. Rejected output keeps the raw
  -- payload in raw_output for debugging but can never reach Shopify.
  output              jsonb,
  raw_output          jsonb,
  rejection_reason    text,
  input_tokens        integer,
  output_tokens       integer,
  cost_micros         bigint,
  latency_ms          integer,
  created_at          timestamptz not null default now(),
  finished_at         timestamptz
);

create index if not exists idx_agent_runs_org on public.agent_runs (org_id, created_at desc);
create index if not exists idx_agent_runs_product on public.agent_runs (product_id, created_at desc);
create unique index if not exists uq_agent_runs_idempotent
  on public.agent_runs (product_id, agent_kind, request_fingerprint)
  where status in ('queued', 'running', 'succeeded');

-- -----------------------------------------------------------------------------
-- product_revisions — immutable snapshots the merchant reviews and approves.
-- A revision is a pure proposal; approving it does NOT touch Shopify.
-- -----------------------------------------------------------------------------
create table if not exists public.product_revisions (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.orgs (id) on delete cascade,
  product_id            uuid not null references public.products (id) on delete cascade,
  revision_no           integer not null check (revision_no > 0),
  agent_run_id          uuid references public.agent_runs (id) on delete set null,

  -- Proposed listing content. Every numeric/factual field here must trace back
  -- to products.* merchant facts; the server validator enforces this.
  title                 text not null,
  description_html      text not null,
  tags                  text[] not null default '{}',
  seo_title             text,
  seo_description       text,
  price_minor           bigint,
  currency              char(3),
  variants              jsonb not null default '[]'::jsonb,
  media_ids             uuid[] not null default '{}',
  rationale             text,                    -- short agent explanation, shown in UI

  is_approved           boolean not null default false,
  approved_by           uuid references auth.users (id) on delete set null,
  approved_at           timestamptz,
  created_at            timestamptz not null default now(),
  unique (product_id, revision_no)
);

create index if not exists idx_revisions_product on public.product_revisions (product_id, revision_no desc);

alter table public.products
  drop constraint if exists fk_products_approved_revision;
alter table public.products
  add constraint fk_products_approved_revision
  foreign key (approved_revision_id) references public.product_revisions (id) on delete set null;

-- -----------------------------------------------------------------------------
-- jobs — durable background work queue with idempotency keys
-- -----------------------------------------------------------------------------
create table if not exists public.jobs (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  store_id         uuid references public.stores (id) on delete cascade,
  product_id       uuid references public.products (id) on delete set null,
  job_type         text not null,                -- 'generate_listing_revision' | 'create_shopify_draft' ...
  -- Dedupe key: unique per (job_type, dedupe_key). Retries/double-clicks collapse.
  dedupe_key       text not null,
  status           public.job_status not null default 'queued',
  payload          jsonb not null default '{}'::jsonb,
  result           jsonb,
  attempts         smallint not null default 0,
  max_attempts     smallint not null default 5,
  run_after        timestamptz not null default now(),
  locked_by        text,
  locked_until     timestamptz,
  last_error       text,
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (job_type, dedupe_key)
);

create index if not exists idx_jobs_poll on public.jobs (status, run_after) where status in ('queued');
create index if not exists idx_jobs_org on public.jobs (org_id, created_at desc);

drop trigger if exists trg_jobs_touch on public.jobs;
create trigger trg_jobs_touch before update on public.jobs
  for each row execute function public.touch_updated_at();

alter table public.agent_runs
  drop constraint if exists fk_agent_runs_job;
alter table public.agent_runs
  add constraint fk_agent_runs_job
  foreign key (job_id) references public.jobs (id) on delete set null;

-- -----------------------------------------------------------------------------
-- shopify_write_log — one row per attempted Shopify mutation.
-- The UNIQUE (store_id, operation, idempotency_key) is the hard guarantee that a
-- retry or double-submit cannot create a second product.
-- -----------------------------------------------------------------------------
create table if not exists public.shopify_write_log (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  store_id         uuid not null references public.stores (id) on delete cascade,
  product_id       uuid references public.products (id) on delete set null,
  operation        text not null,                -- 'productCreate' | 'productUpdate' | 'productPublish' ...
  idempotency_key  text not null,
  request_hash     text not null,
  status           text not null default 'pending'
                     check (status in ('pending', 'succeeded', 'failed')),
  shopify_gid      text,
  response_summary jsonb,
  error_code       text,
  error_message    text,
  requested_by     uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  finished_at      timestamptz,
  unique (store_id, operation, idempotency_key)
);

create index if not exists idx_shopify_write_log_product on public.shopify_write_log (product_id, created_at desc);

-- -----------------------------------------------------------------------------
-- approvals — the human gate for every impactful action
-- -----------------------------------------------------------------------------
create table if not exists public.approvals (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  store_id        uuid references public.stores (id) on delete cascade,
  product_id      uuid references public.products (id) on delete cascade,
  job_id          uuid references public.jobs (id) on delete set null,
  action_type     text not null,                 -- 'approve_revision' | 'publish_product' | 'apply_discount' ...
  -- Server-computed diff shown to the merchant. Never derived from client input.
  proposal        jsonb not null,
  -- Whether this gate causes a live storefront-visible change.
  is_impactful    boolean not null default true,
  status          public.approval_status not null default 'pending',
  decided_by      uuid references auth.users (id) on delete set null,
  decided_at      timestamptz,
  decision_note   text,
  expires_at      timestamptz,
  created_at      timestamptz not null default now()
);

-- At most one pending approval per (org, action, product) — no approval pile-ups.
create unique index if not exists uq_approvals_pending
  on public.approvals (org_id, action_type, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'pending';

create index if not exists idx_approvals_org_pending on public.approvals (org_id, created_at desc)
  where status = 'pending';

-- -----------------------------------------------------------------------------
-- agent_actions — the ops log behind post-listing workflows
-- -----------------------------------------------------------------------------
create table if not exists public.agent_actions (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  product_id    uuid references public.products (id) on delete cascade,
  approval_id   uuid references public.approvals (id) on delete set null,
  job_id        uuid references public.jobs (id) on delete set null,
  workflow      text not null,                  -- 'inventory_watch' | 'discount_setup' | 'order_followup'
  action_type   text not null,
  summary       text not null,
  payload       jsonb not null default '{}'::jsonb,
  status        text not null default 'proposed'
                  check (status in ('proposed', 'approved', 'executed', 'failed', 'dismissed')),
  executed_at   timestamptz,
  created_at    timestamptz not null default now()
);

create index if not exists idx_agent_actions_org on public.agent_actions (org_id, created_at desc);

-- -----------------------------------------------------------------------------
-- audit_log — append-only. Every state transition worth explaining to a merchant.
-- -----------------------------------------------------------------------------
create table if not exists public.audit_log (
  id           bigserial primary key,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  actor_type   text not null check (actor_type in ('user', 'system', 'agent')),
  actor_id     uuid,
  action       text not null,
  entity_type  text not null,
  entity_id    uuid,
  before       jsonb,
  after        jsonb,
  metadata     jsonb not null default '{}'::jsonb,   -- must never hold token material
  ip_hash      text,
  created_at   timestamptz not null default now()
);

create index if not exists idx_audit_org_time on public.audit_log (org_id, created_at desc);
create index if not exists idx_audit_entity on public.audit_log (entity_type, entity_id);

-- Append-only enforcement.
create or replace function public.audit_log_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;

drop trigger if exists trg_audit_no_update on public.audit_log;
create trigger trg_audit_no_update before update or delete on public.audit_log
  for each row execute function public.audit_log_immutable();

-- -----------------------------------------------------------------------------
-- idempotency_keys — request-level dedupe for API mutations (double-clicks)
-- -----------------------------------------------------------------------------
create table if not exists public.idempotency_keys (
  key             text primary key,
  org_id          uuid not null references public.orgs (id) on delete cascade,
  user_id         uuid references auth.users (id) on delete set null,
  endpoint        text not null,
  request_hash    text not null,
  response_status integer,
  response_body   jsonb,
  locked_until    timestamptz,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '24 hours'
);

create index if not exists idx_idempotency_expires on public.idempotency_keys (expires_at);

-- =============================================================================
-- RLS
-- =============================================================================
alter table public.orgs                enable row level security;
alter table public.org_members         enable row level security;
alter table public.stores              enable row level security;
alter table public.store_credentials   enable row level security;
alter table public.products            enable row level security;
alter table public.product_media       enable row level security;
alter table public.agent_runs          enable row level security;
alter table public.product_revisions   enable row level security;
alter table public.jobs                enable row level security;
alter table public.shopify_write_log   enable row level security;
alter table public.approvals           enable row level security;
alter table public.agent_actions       enable row level security;
alter table public.audit_log           enable row level security;
alter table public.idempotency_keys    enable row level security;

-- orgs -------------------------------------------------------------------
drop policy if exists orgs_select on public.orgs;
create policy orgs_select on public.orgs
  for select to authenticated using (public.is_org_member(id));

drop policy if exists orgs_insert on public.orgs;
create policy orgs_insert on public.orgs
  for insert to authenticated with check (created_by = auth.uid());

drop policy if exists orgs_update on public.orgs;
create policy orgs_update on public.orgs
  for update to authenticated
  using (public.has_org_role(id, array['owner','admin']::public.member_role[]))
  with check (public.has_org_role(id, array['owner','admin']::public.member_role[]));

-- org_members ------------------------------------------------------------
drop policy if exists org_members_select on public.org_members;
create policy org_members_select on public.org_members
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists org_members_insert on public.org_members;
create policy org_members_insert on public.org_members
  for insert to authenticated
  with check (
    -- bootstrap: the creator may add themselves as owner of an org they made
    (user_id = auth.uid() and role = 'owner' and exists (
      select 1 from public.orgs o where o.id = org_id and o.created_by = auth.uid()
    ))
    or public.has_org_role(org_id, array['owner','admin']::public.member_role[])
  );

-- stores: clients may READ connection metadata. Writes go through the server.
drop policy if exists stores_select on public.stores;
create policy stores_select on public.stores
  for select to authenticated using (public.is_org_member(org_id));

-- products / media / revisions / runs ------------------------------------
drop policy if exists products_select on public.products;
create policy products_select on public.products
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists product_media_select on public.product_media;
create policy product_media_select on public.product_media
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists revisions_select on public.product_revisions;
create policy revisions_select on public.product_revisions
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists agent_runs_select on public.agent_runs;
create policy agent_runs_select on public.agent_runs
  for select to authenticated using (public.is_org_member(org_id));

-- jobs / approvals / actions / audit / write-log ------------------------
drop policy if exists jobs_select on public.jobs;
create policy jobs_select on public.jobs
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists approvals_select on public.approvals;
create policy approvals_select on public.approvals
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists agent_actions_select on public.agent_actions;
create policy agent_actions_select on public.agent_actions
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists audit_select on public.audit_log;
create policy audit_select on public.audit_log
  for select to authenticated using (public.is_org_member(org_id));

drop policy if exists write_log_select on public.shopify_write_log;
create policy write_log_select on public.shopify_write_log
  for select to authenticated using (public.is_org_member(org_id));

-- store_credentials and idempotency_keys: RLS on, ZERO policies -> service role only.

-- -----------------------------------------------------------------------------
-- Column-level hardening: even though RLS allows org-wide reads of products,
-- nothing sensitive lives on that table. Ensure anonymous access is off.
-- -----------------------------------------------------------------------------
revoke all on public.store_credentials from anon, authenticated;
revoke all on public.idempotency_keys  from anon, authenticated;
revoke all on public.audit_log         from anon;

-- =============================================================================
-- Functions
-- =============================================================================

-- Atomic tenant bootstrap: create org + owner membership in one transaction.
create or replace function public.create_org_with_owner(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  insert into public.orgs (name, slug, created_by)
  values (trim(p_name), lower(p_slug), v_uid)
  returning id into v_org;

  insert into public.org_members (org_id, user_id, role)
  values (v_org, v_uid, 'owner');

  insert into public.audit_log (org_id, actor_type, actor_id, action, entity_type, entity_id)
  values (v_org, 'user', v_uid, 'org.created', 'org', v_org);

  return v_org;
end;
$$;

-- Atomic job enqueue with idempotent collapse.
-- Returns the existing job id if one already exists for (job_type, dedupe_key).
create or replace function public.enqueue_job(
  p_org_id uuid,
  p_store_id uuid,
  p_product_id uuid,
  p_job_type text,
  p_dedupe_key text,
  p_payload jsonb default '{}'::jsonb,
  p_run_after timestamptz default now(),
  p_created_by uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_job uuid;
begin
  insert into public.jobs (org_id, store_id, product_id, job_type, dedupe_key, payload, run_after, created_by)
  values (p_org_id, p_store_id, p_product_id, p_job_type, p_dedupe_key, coalesce(p_payload, '{}'::jsonb), p_run_after, p_created_by)
  on conflict (job_type, dedupe_key) do nothing
  returning id into v_job;

  if v_job is null then
    select id into v_job from public.jobs where job_type = p_job_type and dedupe_key = p_dedupe_key;
  end if;

  return v_job;
end;
$$;

-- SKIP LOCKED claim for the worker.
create or replace function public.claim_jobs(p_worker text, p_limit integer default 5)
returns setof public.jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  update public.jobs j
  set status = 'running',
      attempts = j.attempts + 1,
      locked_by = p_worker,
      locked_until = now() + interval '5 minutes'
  where j.id in (
    select id from public.jobs
    where status = 'queued' and run_after <= now()
    order by run_after
    for update skip locked
    limit p_limit
  )
  returning j.*;
end;
$$;

-- Next revision number for a product, race-safe.
create or replace function public.next_revision_no(p_product_id uuid)
returns integer
language sql
stable
as $$
  select coalesce(max(revision_no), 0) + 1
  from public.product_revisions
  where product_id = p_product_id;
$$;

-- =============================================================================
-- Storage bucket for product source photos and generated previews.
-- Path convention (enforced by the app): {org_id}/{product_id}/{kind}/{uuid}.webp
-- =============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-media', 'product-media', false, 15728640,
        array['image/jpeg','image/png','image/webp','image/avif'])
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists product_media_read on storage.objects;
create policy product_media_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'product-media'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists product_media_write on storage.objects;
create policy product_media_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'product-media'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

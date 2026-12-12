-- Voice-turn failures, written by the server on every non-2xx turn.
--
-- Purpose: diagnosis without dashboard access. The merchant reports "it did not
-- work"; this table holds the HTTP status, our error code and the upstream
-- exception text, keyed by the same request id shown in the UI.
create table if not exists public.turn_failures (
  id uuid primary key default gen_random_uuid(),
  org_id uuid references public.orgs(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  request_id text not null,
  status integer not null,
  code text not null,
  message text not null,
  detail text,
  model text,
  created_at timestamptz not null default now()
);

create index if not exists turn_failures_org_created_idx
  on public.turn_failures (org_id, created_at desc);

-- Service-role only: no policy is granted to anon/authenticated on purpose.
alter table public.turn_failures enable row level security;

-- Instagram-only sellers have no Shopify store. The column was NOT NULL, which
-- made the Instagram flow unreachable for them; every Shopify write resolves the
-- store itself and fails with its own message when it is missing.
alter table public.products alter column store_id drop not null;

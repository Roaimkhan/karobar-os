/**
 * Supabase schema types for Karobar OS.
 *
 * Authored to match `supabase/migrations/*` exactly. If the schema changes,
 * regenerate with:
 *   supabase gen types typescript --project-id yjzccetjjfadjbpqrdcq > src/lib/database.types.ts
 *
 * Insert/Update are derived from Row so a typo'd column fails at compile time
 * instead of at runtime.
 */

type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type TableDef<Row, RequiredKeys extends keyof Row = never> = {
  Row: Row;
  Insert: Partial<Row> & Pick<Row, RequiredKeys>;
  Update: Partial<Row>;
  Relationships: [];
};

// --- enums ------------------------------------------------------------------
export type MemberRole = "owner" | "admin" | "member";
export type StorePlatform = "shopify";
export type StoreConnectionStatus = "connected" | "invalid_token" | "revoked" | "error";
export type ProductStatus =
  | "intake"
  | "generating"
  | "needs_review"
  | "approved"
  | "shopify_drafted"
  | "published"
  | "archived";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "superseded";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "dead_lettered" | "canceled";
export type AgentRunStatus = "queued" | "running" | "succeeded" | "failed" | "schema_rejected";
export type MediaKind = "source" | "generated_angle" | "generated_lifestyle" | "generated_detail";

// --- rows -------------------------------------------------------------------
export type OrgRow = {
  id: string;
  name: string;
  slug: string;
  country_code: string;
  currency: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type OrgMemberRow = {
  org_id: string;
  user_id: string;
  role: MemberRole;
  created_at: string;
};

export type StoreRow = {
  id: string;
  org_id: string;
  platform: StorePlatform;
  shop_domain: string;
  shop_name: string | null;
  shop_currency: string | null;
  connection_status: StoreConnectionStatus;
  scopes: string[];
  last_verified_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type StoreCredentialRow = {
  store_id: string;
  ct_b64: string;
  iv_b64: string;
  tag_b64: string;
  refresh_ct_b64: string | null;
  refresh_iv_b64: string | null;
  refresh_tag_b64: string | null;
  key_version: number;
  auth_mode: "oauth" | "custom_token" | "client_credentials";
  scopes: string[];
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  refresh_locked_until: string | null;
  refresh_error: string | null;
  rotated_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ConnectionGrant = "authorization_code" | "client_credentials" | "custom_token";

export type ConnectionAttemptRow = {
  id: string;
  org_id: string;
  user_id: string | null;
  shop_domain: string;
  grant_type: ConnectionGrant;
  status: "started" | "succeeded" | "failed";
  reason_code: string | null;
  reason_detail: string | null;
  request_id: string | null;
  created_at: string;
  resolved_at: string | null;
};

export type ShopifyOAuthStateRow = {
  state: string;
  org_id: string;
  user_id: string;
  shop_domain: string;
  return_to: string;
  consumed_at: string | null;
  created_at: string;
  expires_at: string;
};

export type InstagramAccountRow = {
  id: string;
  org_id: string;
  ig_user_id: string;
  username: string | null;
  account_type: string | null;
  page_id: string | null;
  page_name: string | null;
  connection_status: "connected" | "revoked" | "invalid_token";
  scopes: string[];
  token_expires_at: string | null;
  last_verified_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type InstagramCredentialRow = {
  instagram_account_id: string;
  /** base64 text — these were bytea once, which silently stored the base64
   *  string's utf8 bytes and made the auth tag the wrong length. */
  ct_b64: string;
  iv_b64: string;
  tag_b64: string;
  key_version: number;
  created_at: string;
  updated_at: string;
};

export type InstagramOAuthStateRow = {
  state: string;
  org_id: string;
  user_id: string;
  return_to: string;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
};

export type ProductPreviewRow = {
  id: string;
  org_id: string;
  product_id: string;
  revision_number: number;
  payload_hash: string;
  listing: Json;
  listing_provider: string;
  listing_model: string | null;
  source_image_path: string | null;
  staged_image_paths: string[];
  staged_image_urls: string[];
  image_status: "pending" | "ready" | "unavailable" | "failed";
  image_provider: string | null;
  image_model: string | null;
  image_note: string | null;
  status: "draft" | "approved" | "rejected" | "superseded";
  agent_run_id: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_by: string | null;
  created_at: string;
};

export type ProductRow = {
  id: string;
  org_id: string;
  /** Null when the workspace sells only through Instagram, with no Shopify store. */
  store_id: string | null;
  status: ProductStatus;
  title_hint: string | null;
  description_facts: string | null;
  category: string | null;
  notes: string | null;
  materials: string[];
  price_minor: number | null;
  currency: string | null;
  sku: string | null;
  weight_grams: number | null;
  stock_quantity: number | null;
  variants: Json;
  certifications: string[];
  shopify_product_id: string | null;
  shopify_handle: string | null;
  shopify_admin_url: string | null;
  published_at: string | null;
  approved_revision_id: string | null;
  approved_preview_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ProductMediaRow = {
  id: string;
  org_id: string;
  product_id: string;
  kind: MediaKind;
  storage_path: string;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  byte_size: number | null;
  agent_run_id: string | null;
  is_selected: boolean;
  created_by: string | null;
  created_at: string;
};

export type AgentRunRow = {
  id: string;
  org_id: string;
  product_id: string | null;
  job_id: string | null;
  agent_kind: string;
  provider: string;
  model: string | null;
  prompt_version: string;
  request_fingerprint: string;
  status: AgentRunStatus;
  output: Json | null;
  raw_output: Json | null;
  rejection_reason: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros: number | null;
  latency_ms: number | null;
  created_at: string;
  finished_at: string | null;
};

export type ProductRevisionRow = {
  id: string;
  org_id: string;
  product_id: string;
  revision_no: number;
  agent_run_id: string | null;
  title: string;
  description_html: string;
  tags: string[];
  seo_title: string | null;
  seo_description: string | null;
  price_minor: number | null;
  currency: string | null;
  variants: Json;
  media_ids: string[];
  rationale: string | null;
  is_approved: boolean;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
};

export type JobRow = {
  id: string;
  org_id: string;
  store_id: string | null;
  product_id: string | null;
  job_type: string;
  dedupe_key: string;
  status: JobStatus;
  payload: Json;
  result: Json | null;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_by: string | null;
  locked_until: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

export type ShopifyWriteLogRow = {
  id: string;
  org_id: string;
  store_id: string;
  product_id: string | null;
  operation: string;
  idempotency_key: string;
  request_hash: string;
  status: "pending" | "succeeded" | "failed";
  shopify_gid: string | null;
  response_summary: Json | null;
  error_code: string | null;
  error_message: string | null;
  requested_by: string | null;
  created_at: string;
  finished_at: string | null;
};

export type ApprovalRow = {
  id: string;
  org_id: string;
  store_id: string | null;
  product_id: string | null;
  job_id: string | null;
  action_type: string;
  proposal: Json;
  is_impactful: boolean;
  status: ApprovalStatus;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  expires_at: string | null;
  created_at: string;
};

export type AgentActionRow = {
  id: string;
  org_id: string;
  product_id: string | null;
  approval_id: string | null;
  job_id: string | null;
  workflow: string;
  action_type: string;
  summary: string;
  payload: Json;
  status: "proposed" | "approved" | "executed" | "failed" | "dismissed";
  executed_at: string | null;
  created_at: string;
};

export type AuditLogRow = {
  id: number;
  /** NULL once the owning org has been deleted (history is retained). */
  org_id: string | null;
  purged_org_id: string | null;
  actor_type: "user" | "system" | "agent";
  actor_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Json | null;
  after: Json | null;
  metadata: Json;
  ip_hash: string | null;
  created_at: string;
};

export type IdempotencyKeyRow = {
  key: string;
  org_id: string;
  user_id: string | null;
  endpoint: string;
  request_hash: string;
  response_status: number | null;
  response_body: Json | null;
  locked_until: string | null;
  created_at: string;
  expires_at: string;
};

// --- database ---------------------------------------------------------------
export type Database = {
  public: {
    Tables: {
      orgs: TableDef<OrgRow, "name" | "slug" | "created_by">;
      org_members: TableDef<OrgMemberRow, "org_id" | "user_id">;
      stores: TableDef<StoreRow, "org_id" | "shop_domain">;
      store_credentials: TableDef<StoreCredentialRow, "store_id" | "ct_b64" | "iv_b64" | "tag_b64">;
      connection_attempts: TableDef<ConnectionAttemptRow, "org_id" | "shop_domain" | "grant_type" | "status">;
      shopify_oauth_states: TableDef<ShopifyOAuthStateRow, "state" | "org_id" | "user_id" | "shop_domain">;
      instagram_accounts: TableDef<InstagramAccountRow, "org_id" | "ig_user_id">;
      instagram_credentials: TableDef<InstagramCredentialRow, "instagram_account_id" | "ct_b64" | "iv_b64" | "tag_b64">;
      instagram_oauth_states: TableDef<InstagramOAuthStateRow, "state" | "org_id" | "user_id">;
      product_previews: TableDef<
        ProductPreviewRow,
        "org_id" | "product_id" | "revision_number" | "payload_hash" | "listing"
      >;
      products: TableDef<ProductRow, "org_id" | "store_id">;
      product_media: TableDef<ProductMediaRow, "org_id" | "product_id" | "kind" | "storage_path">;
      agent_runs: TableDef<
        AgentRunRow,
        "org_id" | "agent_kind" | "provider" | "prompt_version" | "request_fingerprint"
      >;
      product_revisions: TableDef<
        ProductRevisionRow,
        "org_id" | "product_id" | "revision_no" | "title" | "description_html"
      >;
      jobs: TableDef<JobRow, "org_id" | "job_type" | "dedupe_key">;
      shopify_write_log: TableDef<
        ShopifyWriteLogRow,
        "org_id" | "store_id" | "operation" | "idempotency_key" | "request_hash"
      >;
      approvals: TableDef<ApprovalRow, "org_id" | "action_type" | "proposal">;
      agent_actions: TableDef<AgentActionRow, "org_id" | "workflow" | "action_type" | "summary">;
      audit_log: TableDef<AuditLogRow, "org_id" | "actor_type" | "action" | "entity_type">;
      idempotency_keys: TableDef<IdempotencyKeyRow, "key" | "org_id" | "endpoint" | "request_hash">;
    };
    Views: Record<never, never>;
    Functions: {
      create_org_with_owner: { Args: { p_name: string; p_slug: string }; Returns: string };
      is_org_member: { Args: { target_org: string }; Returns: boolean };
      has_org_role: { Args: { target_org: string; allowed: MemberRole[] }; Returns: boolean };
      enqueue_job: {
        Args: {
          p_org_id: string;
          p_store_id: string | null;
          p_product_id: string | null;
          p_job_type: string;
          p_dedupe_key: string;
          p_payload?: Json;
          p_run_after?: string;
          p_created_by?: string | null;
        };
        Returns: string;
      };
      claim_jobs: { Args: { p_worker: string; p_limit?: number }; Returns: JobRow[] };
      next_revision_no: { Args: { p_product_id: string }; Returns: number };
      next_preview_revision: { Args: { p_product_id: string }; Returns: number };
    };
    Enums: {
      member_role: MemberRole;
      store_platform: StorePlatform;
      store_connection_status: StoreConnectionStatus;
      product_status: ProductStatus;
      approval_status: ApprovalStatus;
      job_status: JobStatus;
      agent_run_status: AgentRunStatus;
      media_kind: MediaKind;
    };
    CompositeTypes: Record<never, never>;
  };
};

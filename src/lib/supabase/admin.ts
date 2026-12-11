import "server-only";

import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

/**
 * Service-role client. **Bypasses RLS.**
 *
 * Use ONLY inside server code that has already resolved the tenant from the
 * authenticated session (see tenancy.ts). Every call site is responsible for
 * scoping queries by org_id explicitly.
 *
 * Never import this from a Client Component, never log its output.
 */
let cached: SupabaseClient<Database> | null = null;

export function adminClient() {
  if (cached) return cached;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Supabase admin client misconfigured: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing",
    );
  }

  cached = createSupabaseClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cached;
}

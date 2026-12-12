import { adminClient } from "@/lib/supabase/admin";

/**
 * One row per failed voice turn, so a failure can be read back without Vercel's
 * dashboard (which the agent cannot open) or a repro.
 *
 * Logging must never be the reason a turn fails: every write here is wrapped and
 * swallowed. The `code`/`message` pair is what the merchant saw; `detail` is the
 * upstream or exception text, already trimmed.
 */
export type TurnFailure = {
  orgId: string;
  userId: string | null;
  requestId: string;
  code: string;
  message: string;
  detail: string;
  status: number;
  model?: string | null;
};

export async function recordTurnFailure(f: TurnFailure): Promise<void> {
  try {
    await adminClient()
      .from("turn_failures" as never)
      .insert({
        org_id: f.orgId,
        user_id: f.userId,
        request_id: f.requestId,
        code: f.code,
        message: f.message,
        detail: f.detail.slice(0, 2000),
        status: f.status,
        model: f.model ?? null,
      } as never);
  } catch {
    // Storage of the log is best-effort by design.
  }
}

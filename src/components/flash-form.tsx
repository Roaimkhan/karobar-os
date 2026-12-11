"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";

/**
 * Thin wrapper that wires a server action to inline error/success rendering.
 * Children receive nothing special — they're plain inputs inside a <form>.
 */
export function FlashForm({
  action,
  children,
  submitLabel,
  pendingLabel,
  className,
  variant = "primary",
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  children: React.ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  className?: string;
  variant?: "primary" | "ghost";
}) {
  const [state, formAction, pending] = useActionState(action, null);

  return (
    <form action={formAction} className={className}>
      {children}
      {state?.error ? <div className="err" style={{ marginTop: 12 }}>{state.error}</div> : null}
      {state?.ok ? <div className="okbox" style={{ marginTop: 12 }}>{state.ok}</div> : null}
      <div style={{ marginTop: 16 }}>
        <button type="submit" className={variant === "ghost" ? "ghost" : undefined} disabled={pending}>
          {pending ? (pendingLabel ?? "Working…") : submitLabel}
        </button>
      </div>
    </form>
  );
}

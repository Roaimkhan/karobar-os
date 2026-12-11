"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { demoSignInEnabled } from "@/lib/auth/public-config";

/**
 * Password sign-in / sign-up.
 *
 * Sessions are created by Supabase in the browser (anon key) or here (server
 * client, still the anon key). Either way the cookie is the standard
 * @supabase/ssr session cookie, so middleware refresh, requireTenant() and every
 * RLS policy behave exactly as before. No service role is involved.
 */

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  password: z.string().min(8, "Use at least 8 characters").max(200),
  next: z.string().optional(),
});

function safeNext(next: string | undefined | null): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return "/dashboard";
  return next;
}

/** Human-readable, non-leaky mapping for Supabase auth errors. */
function friendlyAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "That email and password don't match an account.";
  if (m.includes("email not confirmed")) return "This account still needs email confirmation. Ask an organiser to confirm it, or use the demo account.";
  if (m.includes("rate limit") || m.includes("too many")) return "Too many attempts just now. Wait a moment and try again.";
  if (m.includes("user already registered")) return "An account with that email already exists. Sign in instead.";
  if (m.includes("password should be") || m.includes("weak password")) return "Choose a stronger password (at least 8 characters).";
  if (m.includes("invalid email")) return "Enter a valid email address.";
  return "We couldn't sign you in. Please try again.";
}

export type SignInResult = { error: string } | undefined;

export async function signInWithPasswordAction(
  _prev: SignInResult,
  formData: FormData,
): Promise<SignInResult> {
  const parsed = Credentials.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check your details" };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) return { error: friendlyAuthError(error.message) };

  redirect(safeNext(parsed.data.next));
}

export async function signUpAction(_prev: SignInResult, formData: FormData): Promise<SignInResult> {
  const parsed = Credentials.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check your details" };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) return { error: friendlyAuthError(error.message) };

  // With email confirmation ON, Supabase returns a user but no session.
  // Say so plainly instead of bouncing the merchant to a login page.
  if (!data.session) {
    return {
      error: "Account created, but this project still requires email confirmation. Confirm the address, then sign in.",
    };
  }

  redirect(safeNext(parsed.data.next));
}

/**
 * Demo merchant sign-in.
 *
 * The demo account is an ordinary user with no admin rights. Its password lives
 * only in server env, so it is never shipped to the browser. Pressing the demo
 * button performs a real password sign-in through the real auth path.
 */
export async function demoSignInAction(_prev: SignInResult, formData: FormData): Promise<SignInResult> {
  if (!demoSignInEnabled()) {
    return { error: "Demo sign-in is not configured on this deployment." };
  }

  const email = (process.env.DEMO_MERCHANT_EMAIL ?? "").trim().toLowerCase();
  const password = process.env.DEMO_MERCHANT_PASSWORD ?? "";
  const next = formData.get("next");

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return {
      error:
        "The demo account isn't ready yet. An organiser needs to run `npx tsx scripts/seed-demo-merchant.mts` once.",
    };
  }

  redirect(safeNext(typeof next === "string" ? next : undefined));
}

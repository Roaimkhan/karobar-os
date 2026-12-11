import "@/app/globals.css";
import { redirect } from "next/navigation";

import { PopupComplete } from "./popup-complete";

export const dynamic = "force-dynamic";

/**
 * Terminal page for the popup OAuth flow.
 *
 * The callback route redirects here instead of straight to /dashboard, because a
 * plain page load has no opportunity to message the opener and close the window.
 *
 * If no opener exists (link opened directly, or the popup was blocked) we fall
 * back to a normal dashboard redirect, so this page is never a dead end.
 */
export default async function ShopifyCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; shop?: string; reason?: string }>;
}) {
  const { ok, shop, reason } = await searchParams;

  const safeShop =
    shop && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop) ? shop : null;

  if (ok === "1" && safeShop) {
    return <PopupComplete status="connected" shop={safeShop} />;
  }

  if (ok === "1") {
    return <PopupComplete status="connected" shop={null} />;
  }

  // Not a recognised outcome: send the browser somewhere useful.
  if (!reason) redirect(`/dashboard?shopify_error=install_error`);

  return <PopupComplete status="error" reason={reason} />;
}

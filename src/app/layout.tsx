import type { Metadata } from "next";
/*
 * globals.css is NOT imported here.
 *
 * It is hand-written, UNLAYERED CSS: `button { background: var(--clay) }`,
 * `input { background: #fff }` and so on. Unlayered rules outrank every layered
 * Tailwind utility no matter what the selector is, so importing it at the root
 * painted the agent surface clay-orange on top of the indigo theme.
 *
 * It now lives in the layouts/pages that actually want the warm theme
 * ((app)/layout.tsx, login, shopify/complete). The agent route deliberately
 * loads none of it.
 */

export const metadata: Metadata = {
  title: "Karobar OS — autonomous Shopify operations for artisans",
  description:
    "Upload one photo, confirm the facts, and let approval-gated agents handle your Shopify listings and day-to-day store operations.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      {/* globals.css is not loaded here, so nothing resets the document. The
          default 8px body margin left a white frame around every dark page. */}
      <body style={{ margin: 0, background: "#090a10", color: "#e2e8f0" }}>{children}</body>
    </html>
  );
}

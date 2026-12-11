import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Karobar OS — autonomous Shopify operations for artisans",
  description:
    "Upload one photo, confirm the facts, and let approval-gated agents handle your Shopify listings and day-to-day store operations.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Shopify Admin API + all secrets are server-only. Anything unprefixed is
  // server-only by default; the only public values are NEXT_PUBLIC_SUPABASE_URL
  // and NEXT_PUBLIC_SUPABASE_ANON_KEY.
  serverExternalPackages: [],
  // The key-intake route writes to .env.local, which does not exist on Vercel.
  // It self-disables when it sees VERCEL=1, so no config is needed here.
};

export default nextConfig;

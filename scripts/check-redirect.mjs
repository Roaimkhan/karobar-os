// Verifies Supabase accepts (and echoes) the public preview host as a redirect
// target, instead of silently falling back to the Site URL.
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import ws from "ws";

const env = Object.fromEntries(readFileSync(".env.local","utf8").split("\n").filter(l=>l&&!l.startsWith("#")&&l.includes("=")).map(l=>[l.slice(0,l.indexOf("=")).trim(), l.slice(l.indexOf("=")+1).trim()]));
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth:{persistSession:false}, realtime:{transport:ws} });

const PREVIEW = "https://3000-iho3ngsovxjd83e4n6p2w.e2b.app";
const email = `redirectcheck.${Date.now()}@example.com`;
const { data: created } = await admin.auth.admin.createUser({ email, password: "Demo-Pass-9x!Q", email_confirm: true });

for (const target of [`${PREVIEW}/auth/callback`, "http://localhost:3000/auth/callback", "https://evil.example.com/auth/callback"]) {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo: target } });
  if (error) { console.log(`REJECTED  ${target}  -> ${error.message}`); continue; }
  const landed = new URL(data.properties.action_link).searchParams.get("redirect_to");
  const honoured = landed === target;
  console.log(`${honoured ? "HONOURED " : "FALLBACK "} ${target}\n            -> redirect_to = ${landed}`);
}

await admin.auth.admin.deleteUser(created.user.id);

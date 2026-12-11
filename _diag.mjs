import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
const env = Object.fromEntries(readFileSync(new URL("./.env.local", import.meta.url),"utf8").split("\n")
  .filter(l=>l && !l.startsWith("#") && l.includes("=")).map(l=>[l.slice(0,l.indexOf("=")).trim(), l.slice(l.indexOf("=")+1).trim()]));
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth:{persistSession:false}, realtime:{transport: ws} });
const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email: "roimkhan459@gmail.com" });
const th = new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
const ver = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${th}&type=magiclink`, { headers:{ apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY }, redirect:"manual" });
const loc = ver.headers.get("location") ?? "";
const f = new URLSearchParams(loc.split("#")[1] ?? "");
const at = f.get("access_token"), rt = f.get("refresh_token");
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z0-9]+)\./)[1];
const cookies = `sb-${ref}-auth-token=${encodeURIComponent(JSON.stringify({access_token:at, refresh_token:rt, expires_at: Math.floor(Date.now()/1000)+3600, expires_in:3600, token_type:"bearer", user: JSON.parse(Buffer.from(at.split(".")[1],"base64url").toString())}))}`;

const r = await fetch("https://karobar-os-ochre.vercel.app/api/v1/diagnostics/gemini", { headers:{ Cookie: cookies }});
console.log("HTTP", r.status);
console.log(JSON.stringify(await r.json(), null, 1));

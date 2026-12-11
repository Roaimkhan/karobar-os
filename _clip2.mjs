import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
const env = Object.fromEntries(readFileSync(new URL("./.env.local", import.meta.url),"utf8").split("\n")
  .filter(l=>l && !l.startsWith("#") && l.includes("=")).map(l=>[l.slice(0,l.indexOf("=")).trim(), l.slice(l.indexOf("=")+1).trim()]));
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth:{persistSession:false}, realtime:{transport: ws} });
const { data: link } = await admin.auth.admin.generateLink({ type: "magiclink", email: "roimkhan459@gmail.com" });
const th = new URL(link.properties.action_link).searchParams.get("token_hash") ?? link.properties.hashed_token;
const ver = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/verify?token=${th}&type=magiclink`, { headers:{ apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY }, redirect:"manual" });
const f = new URLSearchParams((ver.headers.get("location")??"").split("#")[1] ?? "");
const ref = env.NEXT_PUBLIC_SUPABASE_URL.match(/https:\/\/([a-z0-9]+)\./)[1];
const cookies = `sb-${ref}-auth-token=${encodeURIComponent(JSON.stringify({access_token:f.get("access_token"), refresh_token:f.get("refresh_token"), expires_at: Math.floor(Date.now()/1000)+3600, expires_in:3600, token_type:"bearer", user: JSON.parse(Buffer.from(f.get("access_token").split(".")[1],"base64url").toString())}))}`;
for (const mb of [3.4, 4.7]) {
  const big = Buffer.alloc(Math.round(mb*1_000_000), 1).toString("base64");
  const r = await fetch("https://karobar-os-ochre.vercel.app/api/v1/voice/turn", { method:"POST",
    headers:{ "Content-Type":"application/json", Cookie: cookies },
    body: JSON.stringify({ audio_base64: big, audio_mime_type:"audio/webm", draft:{channel:"unknown",price:null,inventory:null,inferred_weight:null,title:null,description:null,tags:[]}, history:[] }) });
  const t = await r.text();
  console.log(`${mb} MB raw (${(big.length/1e6).toFixed(1)} MB base64) -> HTTP ${r.status} :: ${t.slice(0,90).replace(/\n/g," ")}`);
}

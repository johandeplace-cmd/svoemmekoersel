// Edge Function "push": sender push-beskeder til forældrenes telefoner.
// GET  → den offentlige nøgle, som appen bruger, når man slår push til.
// POST {id} → sender notifikation nr. id (kaldes af databasen). Sendes kun én gang.
// POST {sponsor_nyt} → sender nyt fra en sponsorside til dens sponsorer.
// Nøglerne laves her første gang og gemmes i tabellen push_noegle, som kun serveren kan læse.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const svar = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function noegler() {
  const { data } = await db.from("push_noegle").select("*").eq("id", 1).maybeSingle();
  if (data) return data;
  const k = webpush.generateVAPIDKeys();
  await db.from("push_noegle").insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey });
  const { data: d, error } = await db.from("push_noegle").select("*").eq("id", 1).single();
  if (error) throw error;
  return d;
}

// Besked til sponsorer, der følger et barns delte side.
async function sponsorPush(k: { public_key: string; private_key: string }, id: number) {
  const { data: n } = await db.from("sponsor_nyt").update({ pushet: true }).eq("id", id).eq("pushet", false).select().maybeSingle();
  if (!n) return { sendt: 0 };
  const { data: side } = await db.from("sponsor_sider").select("token, aktiv").eq("familie_id", n.familie_id).maybeSingle();
  if (!side?.aktiv) return { sendt: 0 };
  const { data: abb } = await db.from("sponsor_push").select("*").eq("familie_id", n.familie_id);
  webpush.setVapidDetails("https://johandeplace-cmd.github.io/svoemmekoersel/", k.public_key, k.private_key);
  const indhold = JSON.stringify({ title: "Nyt fra svømningen", body: n.tekst, tag: `s${n.id}`, url: `https://johandeplace-cmd.github.io/svoemmekoersel/side.html?l=${side.token}` });
  let sendt = 0;
  await Promise.all((abb ?? []).map(async (a) => {
    try {
      await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, indhold, { TTL: 86400 });
      sendt++;
    } catch (e) {
      const s = (e as { statusCode?: number }).statusCode;
      if (s === 404 || s === 410) await db.from("sponsor_push").delete().eq("endpoint", a.endpoint);
      else console.error("sponsorpush fejlede", s, (e as Error).message);
    }
  }));
  return { sendt };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const k = await noegler();
    if (req.method === "GET") return svar({ publicKey: k.public_key });

    const body = await req.json();
    if (body.sponsor_nyt) return svar(await sponsorPush(k, body.sponsor_nyt));
    const { id } = body;
    const { data: n } = await db.from("notifikationer").update({ pushet: true }).eq("id", id).eq("pushet", false).select().maybeSingle();
    if (!n) return svar({ sendt: 0 });

    // Forældre i familien, som vil have denne slags besked, og deres telefoner.
    const { data: med } = await db.from("medlemmer").select("email, push_typer").eq("familie_id", n.familie_id);
    const vil = (med ?? []).filter((m) => (m.push_typer ?? []).includes(n.type)).map((m) => m.email);
    if (!vil.length) return svar({ sendt: 0 });
    const { data: abb } = await db.from("push_abonnementer").select("*").in("email", vil);

    webpush.setVapidDetails("https://johandeplace-cmd.github.io/svoemmekoersel/", k.public_key, k.private_key);
    const indhold = JSON.stringify({ title: "Svømmekørsel", body: n.tekst, tag: `n${n.id}`, url: n.type === "tur_ledig" ? "#ledige" : "#plan" });
    let sendt = 0;
    await Promise.all((abb ?? []).map(async (a) => {
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, indhold, { TTL: 86400, urgency: "high" });
        sendt++;
      } catch (e) {
        const s = (e as { statusCode?: number }).statusCode;
        if (s === 404 || s === 410) await db.from("push_abonnementer").delete().eq("endpoint", a.endpoint);
        else console.error("push fejlede", s, (e as { body?: string }).body ?? (e as Error).message);
      }
    }));
    return svar({ sendt });
  } catch (e) {
    console.error(e);
    return svar({ fejl: String((e as Error).message ?? e) }, 500);
  }
});

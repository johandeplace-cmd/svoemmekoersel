// Edge Function "kalender": personlig kalender som iCal til Google Kalender, Outlook og iPhone.
// GET ?t=<personligt link>&typer=traening,staevne,camp,andet&mine=1
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const TYPE: Record<string, string> = { traening: "Træning", staevne: "Stævne", camp: "Camp", andet: "Andet" };

const esc = (s: string) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const utc = (d: string) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function fold(line: string) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 74) return line;
  const out: string[] = []; let cur = "", n = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    if (n + b > (out.length ? 73 : 74)) { out.push(cur); cur = ""; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const t = u.searchParams.get("t") || "";
  if (t.length < 20) return new Response("Ukendt kalender", { status: 404 });
  const { data: m } = await db.from("medlemmer").select("email").eq("kalender_token", t).maybeSingle();
  if (!m) return new Response("Ukendt kalender", { status: 404 });

  const typer = (u.searchParams.get("typer") || "traening,staevne,camp,andet").split(",");
  const kunMine = u.searchParams.get("mine") === "1";
  const fra = new Date(Date.now() - 60 * 864e5).toISOString(), til = new Date(Date.now() + 365 * 864e5).toISOString();
  const { data, error } = await db.rpc("kalender_for", { p_email: m.email, p_fra: fra, p_til: til });
  if (error) return new Response("Fejl", { status: 500 });

  const stamp = utc(new Date().toISOString());
  const linjer = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Svoemmekoersel//VG5//DA", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Svømmekørsel VG5", "X-WR-TIMEZONE:Europe/Copenhagen", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H",
  ];
  for (const a of data ?? []) {
    if (!typer.includes(a.type)) continue;
    if (kunMine && !a.min_tur) continue;
    const titel = `${a.aflyst ? "AFLYST: " : ""}${a.min_tur ? "Du kører · " : ""}${a.navn}`;
    const besk = [TYPE[a.type], a.koersel ? `Kørsel: ${a.koersel}` : "", "https://johandeplace-cmd.github.io/svoemmekoersel/"].filter(Boolean).join("\n");
    linjer.push("BEGIN:VEVENT", `UID:${a.id}@svoemmekoersel`, `DTSTAMP:${stamp}`, `DTSTART:${utc(a.start)}`, `DTEND:${utc(a.slut || a.start)}`,
      fold(`SUMMARY:${esc(titel)}`), fold(`DESCRIPTION:${esc(besk)}`), ...(a.sted ? [fold(`LOCATION:${esc(a.sted)}`)] : []),
      `CATEGORIES:${esc(TYPE[a.type])}`, ...(a.aflyst ? ["STATUS:CANCELLED"] : []), "END:VEVENT");
  }
  linjer.push("END:VCALENDAR");
  return new Response(linjer.join("\r\n") + "\r\n", {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="svoemmekoersel.ics"', "Cache-Control": "max-age=900" },
  });
});

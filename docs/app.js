/* Svømmekørsel – appen. Data kommer fra Supabase (eller demo.js uden opsætning). */
{
const MDR = ["jan","feb","mar","apr","maj","jun","jul","aug","sep","okt","nov","dec"];
const DAG = ["Søndag","Mandag","Tirsdag","Onsdag","Torsdag","Fredag","Lørdag"];
const RET = { begge: "Begge veje", ud: "Udtur", hjem: "Hjemtur" };
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const kl = d => d.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" });
const hhmm = t => t ? String(t).slice(0, 5).replace(":", ".") : "";
function ugeNr(d){const t=new Date(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()));const n=t.getUTCDay()||7;t.setUTCDate(t.getUTCDate()+4-n);const y=new Date(Date.UTC(t.getUTCFullYear(),0,1));return Math.ceil(((t-y)/864e5+1)/7);}
function hvornaar(s){const nu=new Date(),a=new Date(nu.getFullYear(),nu.getMonth(),nu.getDate()),b=new Date(s.getFullYear(),s.getMonth(),s.getDate());const d=Math.round((b-a)/864e5);return d===0?"i dag":d===1?"i morgen":`om ${d} dage`;}
const dato = s => `${s.getDate()}. ${MDR[s.getMonth()]}`;
const tidSiden = d => { const m = Math.round((Date.now() - d) / 6e4); return m < 1 ? "lige nu" : m < 60 ? `${m} min siden` : m < 1440 ? `${Math.round(m/60)} t siden` : `${dato(d)} kl. ${kl(d)}`; };

// ── Data ──────────────────────────────────────────────────────────────
function supabaseApi(c) {
  const token = c.testToken;
  const sb = supabase.createClient(c.supabaseUrl, c.supabaseAnonKey,
    token ? { accessToken: async () => token } : { auth: { persistSession: true, detectSessionInUrl: true, flowType: "implicit" } });
  const ok = r => { if (r.error) throw new Error(r.error.message); return r.data; };
  let inviterKlient;
  return {
    demo: false,
    async email() {
      if (token) return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email;
      const { data } = await sb.auth.getSession();
      return data.session?.user?.email?.toLowerCase() || null;
    },
    async hentSv() {
      const side = await sb.rpc("min_sponsor_side");
      if (side.error) throw new Error(/function|schema cache/i.test(side.error.message) ? "Sponsorvisningen er ikke sat op i Supabase endnu (opdatering 8)." : side.error.message);
      const t = ["sponsor_maal", "sponsor_resultater", "sponsor_opslag", "sponsor_beviser", "sponsorer"];
      const r = await Promise.all(t.map(x => sb.from(x).select("*").eq("familie_id", side.data.familie_id).order(x === "sponsorer" || x === "sponsor_maal" ? "id" : "dato", { ascending: x === "sponsorer" || x === "sponsor_maal" }).order("id", { ascending: false })));
      const [maal, resultater, opslag, beviser, sponsorer] = r.map(x => ok(x) || []);
      const lk = await sb.from("sponsor_likes").select("emne, emne_id").eq("familie_id", side.data.familie_id);
      const likes = {}; for (const x of lk.error ? [] : lk.data) likes[x.emne + x.emne_id] = (likes[x.emne + x.emne_id] || 0) + 1;
      return { side: side.data, maal, resultater, opslag, beviser, sponsorer, likes };
    },
    async upload(fid, blob) {
      const png = blob.type === "image/png";
      const sti = `${fid}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${png ? "png" : "jpg"}`;
      ok(await sb.storage.from("sponsor").upload(sti, blob, { contentType: png ? "image/png" : "image/jpeg" }));
      return sb.storage.from("sponsor").getPublicUrl(sti).data.publicUrl;
    },
    async verify(email, token) { ok(await sb.auth.verifyOtp({ email, token, type: "email" })); },
    async login(email) {
      ok(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } }));
    },
    async logout() { if (!token) await sb.auth.signOut(); },
    // Sender et login-link til en anden forælder (admin). Linket virker på alle enheder.
    async inviter(email) {
      // Egen klient uden gemt login, så admins egen session ikke berøres.
      inviterKlient ||= supabase.createClient(c.supabaseUrl, c.supabaseAnonKey,
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit", storageKey: "svk-inviter" } });
      ok(await inviterKlient.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } }));
      ok(await sb.rpc("marker_inviteret", { p_email: email }));
    },
    async medlemStatus() {
      const [status, anmodninger] = await Promise.all([sb.rpc("medlem_status"), sb.rpc("adgangsanmodninger")]).then(r => r.map(ok));
      return { status, anmodninger };
    },
    async hent() {
      const fra = new Date(Date.now() - 6 * 36e5).toISOString();
      const [f, m, a] = await Promise.all([
        sb.from("familier").select("*").order("id"),
        sb.from("medlemmer").select("*").order("navn"),
        sb.from("aktiviteter").select("*").gte("slut", fra).order("start").limit(200),
      ]).then(r => r.map(ok));
      const ids = a.map(x => x.id);
      const [t, d, b] = ids.length ? await Promise.all([
        sb.from("ture").select("*").in("aktivitet_id", ids),
        sb.from("deltagelse").select("*").in("aktivitet_id", ids),
        sb.from("beskeder").select("aktivitet_id").in("aktivitet_id", ids),
      ]).then(r => r.map(ok)) : [[], [], []];
      const st = await this.hentStaevner();
      const camp = await this.hentCamp();
      // Findes først efter opdatering 6. Fejl betyder bare tomme lister.
      const [sp, nt] = await Promise.all([
        sb.from("sponsor_posteringer").select("*").order("dato", { ascending: false }).order("id", { ascending: false }),
        sb.from("notifikationer").select("*").order("oprettet", { ascending: false }).limit(30)]);
      return { familier: f, medlemmer: m, aktiviteter: a, ture: t, deltagelse: d, beskeder: b, st, camp,
        sponsor: sp.error ? [] : sp.data, notif: nt.error ? [] : nt.data };
    },
    async beskeder(aid) {
      const r = await sb.from("beskeder").select("*, besked_likes(email, navn)").eq("aktivitet_id", aid).order("oprettet");
      if (!r.error) return r.data;   // før opdatering 12 findes likes ikke
      return ok(await sb.from("beskeder").select("*").eq("aktivitet_id", aid).order("oprettet"));
    },
    async hentCamp() {
      const tom = { camp: null, boern: [], program: [], taelling: [], tjek: [], pakke: [], pakket: [] };
      const r = await sb.from("camps").select("*").order("start", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(1);
      if (r.error || !r.data.length) return tom;             // ikke holdleder, eller opdatering 4 ikke kørt
      const c = r.data[0], q = t => sb.from(t).select("*").eq("camp_id", c.id);
      const [boern, program, taelling, pakke] = await Promise.all([q("camp_boern").order("navn"), q("camp_program").order("start"),
        q("camp_taelling").order("oprettet", { ascending: false }), q("camp_pakkeliste").order("sortering").order("id")]).then(x => x.map(ok));
      const [tjek, pakket] = await Promise.all([
        taelling.length ? sb.from("camp_tjek").select("*").in("taelling_id", taelling.map(x => x.id)).then(ok) : [],
        pakke.length ? sb.from("camp_pakket").select("*").in("punkt_id", pakke.map(x => x.id)).then(ok) : []]);
      return { camp: c, boern, program, taelling, tjek, pakke, pakket };
    },
    // Ændringer i Camp-tabellerne. Databasen tillader det kun for holdledere.
    async tabel(op, t, data, match) {
      let q = sb.from(t);
      q = op === "insert" ? q.insert(data) : op === "update" ? q.update(data).match(match) : q.delete().match(match);
      return ok(await q.select());
    },
    async hentStaevner() {
      const fra = new Date(Date.now() - 2 * 864e5).toISOString();
      const r = await sb.from("staevner").select("*").or(`start.gte.${fra},start.is.null`).order("start");
      if (r.error) return { staevner: [], sv: [], loeb: [], tjek: [] };   // før opdatering 3 er kørt
      const ids = r.data.map(x => x.id);
      if (!ids.length) return { staevner: [], sv: [], loeb: [], tjek: [] };
      const [sv, loeb] = await Promise.all([
        sb.from("staevne_svoemmere").select("*").in("staevne_id", ids).order("navn"),
        sb.from("staevne_loeb").select("*").in("staevne_id", ids),
      ]).then(x => x.map(ok));
      const tjek = loeb.length ? ok(await sb.from("staevne_tjek").select("*").in("loeb_id", loeb.map(l => l.id))) : [];
      return { staevner: r.data, sv, loeb, tjek };
    },
    async skriv(aid, tekst, mig) { ok(await sb.from("beskeder").insert({ aktivitet_id: aid, email: mig.email, navn: mig.navn, tekst })); },
    async rpc(fn, args) { return ok(await sb.rpc(fn, args)); },
    async kalender(fra, til) { return ok(await sb.rpc("kalender", { p_fra: fra, p_til: til })); },
    lyt(cb) { sb.channel("alt").on("postgres_changes", { event: "*", schema: "public" }, cb).subscribe(); },
  };
}

const C = window.SVK || {};
const api = C.supabaseUrl && C.supabaseAnonKey ? supabaseApi(C) : window.SVK_DEMO_API();

// ── Tilstand ──────────────────────────────────────────────────────────
const S = { mig: null, fam: {}, familier: [], akt: [], ture: {}, delt: {}, nBesk: {}, medlemmer: [], aaben: new Set(), traad: {}, noteForm: new Set(), fejl: "", status: null, besked: "" };

async function hent() {
  const d = await api.hent();
  S.familier = d.familier; S.fam = Object.fromEntries(d.familier.map(f => [f.id, f]));
  S.medlemmer = d.medlemmer;
  S.akt = d.aktiviteter.map(a => ({ ...a, s: new Date(a.start), e: new Date(a.slut) }));
  S.ture = {}; for (const t of d.ture) (S.ture[t.aktivitet_id] ||= []).push(t);
  for (const k in S.ture) S.ture[k].sort((a, b) => ["begge","ud","hjem"].indexOf(a.retning) - ["begge","ud","hjem"].indexOf(b.retning));
  S.delt = {}; for (const x of d.deltagelse) (S.delt[x.aktivitet_id] ||= {})[x.familie_id] = x;
  S.nBesk = {}; for (const b of d.beskeder) S.nBesk[b.aktivitet_id] = (S.nBesk[b.aktivitet_id] || 0) + 1;
  S.mig = S.medlemmer.find(m => m.email === S.email) || null;
  S.st = d.st || { staevner: [], sv: [], loeb: [], tjek: [] };
  S.camp = d.camp || { camp: null, boern: [], program: [], taelling: [], tjek: [], pakke: [], pakket: [] };
  const m = S.mig || {}, alt = !!m.admin;
  S.adg = { koersel: alt || m.adgang_koersel !== false, staevne: alt || m.adgang_staevne !== false, camp: alt || !!m.adgang_camp || (m.adgang_camp === undefined && !!m.holdleder) };
  S.hl = !!(S.mig && (alt || (m.holdleder && S.adg.staevne)));
  S.sponsor = d.sponsor || [];
  S.notif = d.notif || [];
  S.synk = d.aktiviteter.reduce((m, x) => x.opdateret > m ? x.opdateret : m, "");
}

const famNavn = id => S.fam[id]?.barn ?? "";
const erMin = t => t.status === "tildelt" && t.familie_id === S.mig?.familie_id;
function barnStatus(aid, fid) {
  const d = S.delt[aid]?.[fid];
  if (d?.koersel) return { v: d.koersel, kilde: "forælder" };
  if (d?.holdsport_status === 1) return { v: "med", kilde: "Holdsport" };
  if (d?.holdsport_status === 2) return { v: "ikke_med", kilde: "Holdsport" };
  return { v: null, kilde: "" };
}
function hvemMed(aid) {
  const g = { med: [], ikke_med: [], ukendt: [] };
  for (const f of S.familier) g[barnStatus(aid, f.id).v || "ukendt"].push(f.barn);
  return g;
}
const ledig = t => t.status !== "tildelt";
const ingenMed = aid => { const g = hvemMed(aid); return g.med.length === 0 && g.ukendt.length === 0; };
const minFrameldt = aid => S.mig && barnStatus(aid, S.mig.familie_id).v === "ikke_med";

// ── Visning ───────────────────────────────────────────────────────────
function mark(t) {
  if (ingenMed(t.aktivitet_id)) return `<span class="mark" data-k="anden">Ingen kørsel</span>`;
  if (ledig(t) && minFrameldt(t.aktivitet_id)) return `<span class="mark" data-k="frameldt">${t.retning === "begge" ? "" : `<small>${t.retning}</small>`}${esc(famNavn(S.mig.familie_id))} meldt fra</span>`;
  if (ledig(t)) return `<span class="mark" data-k="ledig">${t.retning === "begge" ? "" : `<small>${t.retning}</small>`}Ledig</span>`;
  const k = erMin(t) ? "min" : "anden";
  return `<span class="mark" data-k="${k}">${t.retning === "begge" ? "" : `<small>${t.retning}</small>`}${esc(famNavn(t.familie_id))}</span>`;
}

function turHtml(a, t) {
  const min = erMin(t), adm = S.mig?.admin;
  const hvem = ledig(t)
    ? (t.status === "udbudt" ? (t.auto_udbudt ? `Udbudt, fordi ${esc(famNavn(t.udbudt_af))} er meldt fra` : `Udbudt af ${esc(famNavn(t.udbudt_af))}`) : "Ingen kører endnu")
    : `${esc(famNavn(t.familie_id))}s familie kører${S.fam[t.familie_id]?.foraeldre ? ` (${esc(S.fam[t.familie_id].foraeldre)})` : ""}`;
  const note = (t.hentes_kl || t.klar_kl || t.note) ? `<p class="pickup">${
      t.hentes_kl ? `Henter i området ca. <b>${hhmm(t.hentes_kl)}</b>. ` : ""}${
      t.klar_kl ? `Stå klar <b>${hhmm(t.klar_kl)}</b>. ` : ""}${esc(t.note)}</p>` : "";
  const knap = [];
  if (ledig(t) && !ingenMed(a.id)) knap.push(minFrameldt(a.id)
    ? `<span class="muted">${esc(famNavn(S.mig.familie_id))} er meldt fra, så I kan ikke tage turen.</span>`
    : `<button type="button" class="btn btn--primary" data-a="tag" data-t="${t.id}">Tag turen</button>`);
  if (min) {
    knap.push(`<button type="button" class="btn btn--secondary" data-a="note" data-t="${t.id}">Skriv afhentning</button>`);
    knap.push(`<button type="button" class="btn btn--secondary" data-a="udbyd" data-t="${t.id}">Meld fra og udbyd</button>`);
  }
  const fra = minFrameldt(a.id) && !min;   // vores barn er meldt fra: ingen valg på turen
  if (t.retning === "begge" && !fra && (min || ledig(t) || adm)) {
    knap.push(`<button type="button" class="btn btn--secondary" data-a="del" data-aid="${a.id}" data-u="hjem">Del op${min ? ", udbyd hjemturen" : " i ud og hjem"}</button>`);
    if (min) knap.push(`<button type="button" class="btn btn--secondary" data-a="del" data-aid="${a.id}" data-u="ud">Del op, udbyd udturen</button>`);
  }
  const kanTildele = !fra && (adm || ledig(t) || min);
  const tildel = kanTildele ? `<label class="assign">Giv turen til
      <select data-a="tildel" data-t="${t.id}"><option value="">Vælg familie</option>${
      S.familier.filter(f => f.id !== t.familie_id && barnStatus(a.id, f.id).v !== "ikke_med").map(f => `<option value="${f.id}">${esc(f.barn)} (${esc(f.foraeldre)})</option>`).join("")}</select></label>` : "";
  const form = S.noteForm.has(t.id) ? `<form class="noteform" data-t="${t.id}">
      <label>Henter i området ca.<input type="time" name="hentes" id="h-${t.id}" value="${hhmm(t.hentes_kl).replace(".", ":")}"></label>
      <label>Børnene står klar<input type="time" name="klar" id="k-${t.id}" value="${hhmm(t.klar_kl).replace(".", ":")}"></label>
      <label class="wide">Note<input type="text" name="note" id="n-${t.id}" maxlength="500" value="${esc(t.note)}" placeholder="Fx: holder ved Netto på Tårnvej"></label>
      <button type="submit" class="btn btn--primary">Gem</button>
      <button type="button" class="btn btn--secondary" data-a="note" data-t="${t.id}">Luk</button></form>` : "";
  return `<div class="trip${min ? " is-mine" : ""}${ledig(t) ? " is-open" : ""}">
    <h4>${RET[t.retning]}</h4><p class="driver">${hvem}</p>${note}${form}
    <div class="actions">${knap.join("")}</div>${tildel}</div>`;
}

function detaljer(a) {
  const ture = S.ture[a.id] || [];
  const delt = ture.length === 2 && ture[0].status === ture[1].status && ture[0].familie_id === ture[1].familie_id
    && (erMin(ture[0]) || ledig(ture[0]) || S.mig?.admin);
  const g = hvemMed(a.id);
  const born = S.familier.map(f => {
    const st = barnStatus(a.id, f.id), egen = f.id === S.mig?.familie_id;
    const tekst = st.v === "med" ? "Med" : st.v === "ikke_med" ? "Ikke med" : "Mangler svar";
    const valg = egen ? `<div class="seg" role="group" aria-label="Skal ${esc(f.barn)} med i kørslen">${
      [["med","Med"],["ikke_med","Ikke med"],["","Følg Holdsport"]].map(([v, l]) =>
        `<button type="button" data-a="kors" data-aid="${a.id}" data-v="${v}" aria-pressed="${(S.delt[a.id]?.[f.id]?.koersel || "") === v}">${l}</button>`).join("")}</div>` : "";
    return `<li class="kid" data-s="${st.v || "ukendt"}"><span class="kid-name">${esc(f.barn)}</span>
      <span class="kid-state">${tekst}${st.kilde ? `<small>${st.kilde}</small>` : ""}</span>${valg}</li>`;
  }).join("");
  const tr = S.traad[a.id];
  const besk = tr === undefined ? `<p class="muted">Henter beskeder</p>` : tr.length ? `<ol class="msgs">${tr.map(b =>
    `<li${b.email === S.email ? ' class="own"' : b.email === "system" ? ' class="system"' : ""}><p class="msg-meta"><b>${esc(b.navn)}</b> ${tidSiden(new Date(b.oprettet))}</p><p>${esc(b.tekst)}</p>${likeKnap(b, a.id)}</li>`).join("")}</ol>`
    : `<p class="muted">Ingen beskeder endnu. Skriv her, hvis I skal aftale noget om kørslen.</p>`;
  return `<div class="detail" id="d-${a.id}">
    ${a.kommentar ? `<p class="note">${esc(a.kommentar)}</p>` : ""}
    <section><h3>Kørsel</h3>${ingenMed(a.id) ? `<p class="pickup">Ingen børn skal med, så der er ingen kørsel. Meldes et barn til, kommer turen tilbage.</p>` : ture.map(t => turHtml(a, t)).join("")}
      ${delt ? `<button type="button" class="btn btn--secondary" data-a="saml" data-aid="${a.id}">Saml ud og hjem igen</button>` : ""}</section>
    <section><h3>Børn</h3><p class="summary">${g.med.length} med${g.ikke_med.length ? `, ${g.ikke_med.length} ikke med` : ""}${g.ukendt.length ? `, ${g.ukendt.length} mangler svar` : ""}</p>
      <ul class="kids">${born}</ul></section>
    <section><h3>Beskeder</h3>${besk}
      <form class="msgform" data-aid="${a.id}"><label class="visually-hidden" for="m-${a.id}">Skriv en besked</label>
        <textarea id="m-${a.id}" name="tekst" rows="2" maxlength="2000" placeholder="Skriv til de andre forældre" required></textarea>
        <button type="submit" class="btn btn--primary">Send</button></form></section>
  </div>`;
}

function raekke(a) {
  const ture = S.ture[a.id] || [], aaben = S.aaben.has(a.id), g = hvemMed(a.id);
  const idag = a.s.toDateString() === new Date().toDateString();
  const fra = minFrameldt(a.id) && !(S.ture[a.id] || []).some(erMin);
  return `<li class="lane-wrap${aaben ? " open" : ""}${a.aflyst ? " cancelled" : ""}${fra ? " not-ours" : ""}">
    <button type="button" class="lane${idag ? " today" : ""}" data-a="vis" data-aid="${a.id}" aria-expanded="${aaben}" aria-controls="d-${a.id}">
      <span class="d"><b>${a.s.getDate()}</b>${DAG[a.s.getDay()].slice(0, 3).toLowerCase()} ${MDR[a.s.getMonth()]}</span>
      <span class="mid"><span class="t">${kl(a.s)}–${kl(a.e)}</span>
        <span class="p">${a.fast ? "" : `<b>${esc(a.navn)}</b> `}${a.aflyst ? "<b>Aflyst</b> " : ""}${esc(a.sted)}</span>
        <span class="p">${fra ? `<b>${esc(famNavn(S.mig.familie_id))} er meldt fra, turen er ikke relevant for jer.</b> ` : ""}${g.med.length} med${g.ukendt.length ? `, ${g.ukendt.length} mangler svar` : ""}${S.nBesk[a.id] ? `, ${S.nBesk[a.id]} ${S.nBesk[a.id] === 1 ? "besked" : "beskeder"}` : ""}</span></span>
      <span class="who-col">${ture.map(mark).join("")}</span>
    </button>${aaben ? detaljer(a) : ""}</li>`;
}

function liste(akt, tom) {
  if (!akt.length) return `<div class="state"><h2>${tom[0]}</h2><p>${tom[1]}</p></div>`;
  const uger = [];
  for (const a of akt) { const u = ugeNr(a.s); if (!uger.length || uger.at(-1).u !== u) uger.push({ u, a: [] }); uger.at(-1).a.push(a); }
  return uger.map(w => `<section class="week" aria-label="Uge ${w.u}"><h2>Uge ${w.u}</h2><ul class="lanes">${w.a.map(raekke).join("")}</ul></section>`).join("");
}

function plakat(a) {
  const ture = S.ture[a.id] || [], mine = ture.filter(erMin), g = hvemMed(a.id);
  const t = mine[0] || ture[0];
  const hvem = mine.length ? (mine.length === ture.length ? "Du kører" : `Du kører ${mine.map(x => RET[x.retning].toLowerCase()).join(" og ")}`)
    : ture.map(x => ledig(x) ? "Ledig" : famNavn(x.familie_id)).join(" og ") + (ture.some(ledig) ? "" : " kører");
  return `<section class="next" aria-labelledby="next-h"><h2 id="next-h">${mine.length ? "Din næste kørsel" : "Næste aktivitet"}</h2>
    <div class="bill">
      <div class="pass pass-1"><div class="day">${DAG[a.s.getDay()]}</div><div class="date">${dato(a.s)}, ${hvornaar(a.s)}</div></div>
      <div class="pass pass-2"><div class="time">${kl(a.s)}</div><div class="until">til ${kl(a.e)}</div></div>
      <div class="who"><div class="label">${esc(a.navn)}</div><div class="name">${esc(hvem)}</div></div>
    </div>
    <p class="meta">${esc(a.sted)}. Med: ${g.med.map(esc).join(", ") || "ingen endnu"}${g.ukendt.length ? `. Mangler svar: ${g.ukendt.map(esc).join(", ")}` : ""}.</p>
    ${t && (t.hentes_kl || t.klar_kl) ? `<p class="note">${t.hentes_kl ? `Henter i området ca. ${hhmm(t.hentes_kl)}. ` : ""}${t.klar_kl ? `Stå klar ${hhmm(t.klar_kl)}.` : ""} ${esc(t.note)}</p>` : ""}
    <button type="button" class="btn btn--secondary" data-a="vis" data-aid="${a.id}">Se kørsel og beskeder</button></section>`;
}

const tid = d => d ? `${dato(new Date(d))} kl. ${kl(new Date(d))}` : "";
const ADGANGE = [["koersel", "Kørsel", "adgang_koersel"], ["staevne", "Stævne", "adgang_staevne"], ["holdleder", "Holdleder", "holdleder"], ["camp", "Camp", "adgang_camp"]];
const har = (m, felt) => felt === "adgang_camp" ? (m.adgang_camp ?? !!m.holdleder) : felt === "holdleder" ? !!m.holdleder : m[felt] !== false;
function medlemStatus(m) {
  const st = (S.status || []).find(x => x.email === m.email) || {};
  const sendt = [st.inviteret, st.mail_sendt].filter(Boolean).sort().at(-1);
  if (st.sidst_inde) return { k: "ok", t: "Har adgang", d: `Sidst logget ind ${tid(st.sidst_inde)}` };
  if (sendt) return { k: "sendt", t: "Invitation sendt", d: `${tid(sendt)}. Har ikke logget ind endnu` };
  return { k: "ingen", t: "Ikke inviteret", d: "Har ikke fået en login-mail" };
}

function foraeldre() {
  if (!S.mig?.admin) return `<div class="state"><h2>Kun for admin</h2></div>`;
  const forklaring = `<p class="muted">Tryk på en adgang for at slå den til eller fra. Kørsel er plan og ture, Stævne er stævnefanen, Holdleder giver afkrydsning ved stævner, og Camp er campfanen.</p>`;
  if (S.status === null) { hentStatus(); }
  const rk = S.medlemmer.slice().sort((a, b) => a.familie_id - b.familie_id || a.navn.localeCompare(b.navn, "da"));
  const n = { ok: 0, sendt: 0, ingen: 0 }; rk.forEach(m => n[medlemStatus(m).k]++);
  return `<section class="admin"><h2>Forældre med adgang</h2>
    ${forklaring}<p class="summary">${n.ok} har adgang, ${n.sendt} er inviteret men ikke logget ind, ${n.ingen} er ikke inviteret.</p>
    ${S.besked ? `<p class="state" role="status">${esc(S.besked)}</p>` : ""}
    ${(S.anmod || []).length ? `<section class="requests" aria-labelledby="anmod-h"><h3 id="anmod-h">Har bedt om adgang</h3>
      <p class="muted">Har prøvet at logge ind, men er ikke tilføjet. Vælg barn og giv adgang.</p>
      <ul class="members">${S.anmod.map((a, i) => `<li class="member" data-s="anmod"><div class="member-who"><b>${esc(a.email)}</b><span class="muted">Seneste forsøg ${tid(a.seneste)}</span></div>
        <form class="grantform" data-e="${esc(a.email)}"><label>Navn<input type="text" name="navn" id="an-navn-${i}" required autocomplete="off"></label>
          <label>Barn<select name="familie" id="an-fam-${i}">${S.familier.map(f => `<option value="${f.id}">${esc(f.barn)}</option>`).join("")}<option value="">Intet barn</option></select></label>
          <button type="submit" class="btn btn--primary">Giv adgang</button></form></li>`).join("")}</ul></section>` : ""}
    <ul class="members">${rk.map(m => { const st = medlemStatus(m), mig = m.email === S.email;
      return `<li class="member" data-s="${st.k}">
        <div class="member-who"><span><b>${esc(m.navn)}</b>${m.admin ? " (admin)" : m.holdleder ? " (holdleder)" : ""}</span><span class="muted">${m.familie_id ? `${esc(famNavn(m.familie_id))}, ` : "Intet barn, "}${esc(m.email)}</span></div>
        <div class="member-state"><span class="pill" data-s="${st.k}">${st.t}</span><small>${esc(st.d)}</small></div>
        <div class="access" role="group" aria-label="Adgang for ${esc(m.navn)}">${m.admin ? `<span class="muted">Admin: adgang til alt</span>` : ADGANGE.map(([k, t, felt]) =>
          `<button type="button" class="acc" data-a="adgang" data-e="${esc(m.email)}" data-k="${k}" aria-pressed="${har(m, felt)}"${k === "holdleder" && !har(m, "adgang_staevne") ? " disabled" : ""}>${t}</button>`).join("")}</div>
        <div class="member-act">${mig ? "" : `<button type="button" class="btn ${st.k === "ingen" ? "btn--primary" : "btn--secondary"}" data-a="inviter" data-e="${esc(m.email)}">${st.k === "ingen" ? "Send invitation" : "Send igen"}</button>
          <button type="button" class="btn btn--secondary" data-a="fjern" data-e="${esc(m.email)}">Fjern</button>`}</div></li>`; }).join("")}</ul>
    <form class="memberform" id="nyt-medlem"><h3>Tilføj forælder</h3>
      <label>Navn<input type="text" name="navn" id="nm-navn" required autocomplete="off"></label>
      <label>Mail<input name="email" id="nm-mail" type="email" inputmode="email" required autocomplete="off"></label>
      <label>Barn<select name="familie" id="nm-fam">${S.familier.map(f => `<option value="${f.id}">${esc(f.barn)} (${esc(f.foraeldre)})</option>`).join("")}<option value="">Intet barn (fx hjælper)</option></select></label>
      <fieldset class="wide accfs"><legend>Adgang</legend>
        <label class="check"><input type="checkbox" name="koersel" id="nm-koersel" checked> Kørsel (plan og ture)</label>
        <label class="check"><input type="checkbox" name="staevne" id="nm-staevne" checked> Stævne</label>
        <label class="check"><input type="checkbox" name="holdleder" id="nm-holdleder"> Holdleder ved stævner</label>
        <label class="check"><input type="checkbox" name="camp" id="nm-camp"> Camp</label></fieldset>
      <label class="check"><input type="checkbox" name="inviter" id="nm-inviter" checked> Send invitation med det samme</label>
      <label class="check"><input type="checkbox" name="admin" id="nm-admin"> Må også administrere</label>
      <button type="submit" class="btn btn--primary">Tilføj</button>
      <p class="muted">Invitationen er en mail med et login-link. Forælderen kan også selv bede om et link på forsiden.</p></form></section>`;
}

async function hentStatus() {
  try { const r = await api.medlemStatus(); S.status = r.status; S.anmod = r.anmodninger; }
  catch (e) { S.status = []; S.anmod = []; S.besked = `Kunne ikke hente status: ${e.message}`; }
  if ((location.hash.slice(1) || "plan") === "foraeldre") tegn();
}

async function inviter(email) {
  try { await api.inviter(email); S.besked = `Invitation sendt til ${email}.`; }
  catch (e) { S.besked = /rate|limit|seconds/i.test(e.message) ? `Vent et minut, før du sender til ${email} igen.` : `Invitationen kunne ikke sendes: ${e.message}`; }
  await hentStatus();
}

function tegn() {
  const tilladt = [S.adg.koersel && "plan", S.adg.koersel && "ledige", S.adg.koersel && "mine", S.mig && "kalender", S.adg.staevne && "staevne", S.adg.camp && "camp", harSponsor() && "sponsor", harSponsor() && S.mig?.familie_id && "sponsorvisning", S.mig?.admin && "foraeldre", S.mig && "indstillinger"].filter(Boolean);
  let v = location.hash.slice(1) || tilladt[0] || "plan";
  if (!tilladt.includes(v)) v = tilladt[0] || "plan";
  document.querySelectorAll('#views a[data-v="plan"], #views a[data-v="ledige"], #views a[data-v="mine"]').forEach(a => { a.hidden = !S.adg.koersel; });
  document.querySelectorAll("#views a").forEach(a => a.setAttribute("aria-current", a.dataset.v === v ? "page" : "false"));
  const nu = Date.now(), kommende = S.akt.filter(a => a.e.getTime() >= nu);
  const ledige = kommende.filter(a => !a.aflyst && !ingenMed(a.id) && !minFrameldt(a.id) && (S.ture[a.id] || []).some(ledig));
  const ledigeVis = kommende.filter(a => S.aaben.has(a.id) || (!a.aflyst && !ingenMed(a.id) && !minFrameldt(a.id) && (S.ture[a.id] || []).some(ledig)));
  $("#ledige-antal").textContent = ledige.length ? `(${ledige.length})` : "";
  $("#admin-link").hidden = !S.mig?.admin;
  let html = S.fejl ? `<div class="state error" role="alert"><p>${esc(S.fejl)}</p></div>` : "";
  $("#staevne-link").hidden = !S.adg.staevne;
  $("#camp-link").hidden = !S.adg.camp;
  $("#sponsor-link").hidden = !harSponsor();
  $("#sv-link").hidden = !(harSponsor() && S.mig?.familie_id);
  if (S.visNotif) html += notifPanel();
  if (tilladt.length <= 1 && v !== "indstillinger") html += `<div class="state"><h2>Ingen adgang endnu</h2><p>Bed en admin om at give dig adgang under Forældre.</p></div>`;
  else if (v === "camp") html += campSide();
  else if (v === "sponsor") html += sponsorSide();
  else if (v === "indstillinger") html += indstillinger();
  else if (v === "sponsorvisning") html += sponsorvisning();
  else if (v === "kalender") html += kalenderSide();
  else if (v === "staevne") html += staevneSide();
  else if (v === "foraeldre") html += foraeldre();
  else if (v === "ledige") html += `<p class="intro">Ture uden chauffør. Den første, der trykker Tag turen, får den. Aftal gerne i tråden først.</p>` +
    liste(ledigeVis, ["Ingen ledige ture", "Alle ture har en chauffør lige nu."]);
  else if (v === "mine") html += liste(kommende.filter(a => S.aaben.has(a.id) || (S.ture[a.id] || []).some(erMin)), ["Ingen ture", "Din familie har ingen ture i den kommende periode."]);
  else {
    const n = kommende.find(a => !a.aflyst && (S.ture[a.id] || []).some(erMin)) || kommende.find(a => !a.aflyst);
    html += (n ? plakat(n) : "") + `<p class="note holdsport-note"><b>Bemærk:</b> Til- og frameldinger kommer fra Holdsport, men det går kun den vej. Melder du dit barn fra her i appen, bliver det ikke sendt til Holdsport. Meld derfor også fra i Holdsport, så trænerne ved det.</p>` + liste(kommende, ["Ingen aktiviteter", "Der er ingen aktiviteter fra Holdsport i den kommende periode. Listen opdateres hvert kvarter."]);
  }
  $("#app").innerHTML = html;
  $("#app").setAttribute("aria-busy", "false");
}

function header() {
  const ul = (S.notif || []).filter(n => !n.laest).length;
  $("#mig").innerHTML = S.mig ? `${S.mig.familie_id ? `<button type="button" class="linkbtn bell" data-a="notif" aria-expanded="${!!S.visNotif}">Notifikationer${ul ? ` <span class="badge">${ul}</span>` : ""}</button>` : ""}<span>${esc(S.mig.navn)}${S.mig.familie_id ? `, ${esc(famNavn(S.mig.familie_id))}s familie` : ""}</span>${
    api.demo ? api.skiftHtml(S.mig.email) : `<button type="button" class="linkbtn" data-a="logud">Log ud</button>`}` : "";
  $("#views").hidden = !S.mig;
  $("#fod").innerHTML = `<p>${api.demo ? "Demo med eksempeldata. Intet gemmes. " : ""}Tider og til- og frameldinger hentes fra Holdsport hvert kvarter mellem kl. 5 og 23.${S.synk ? ` Sidst hentet ${dato(new Date(S.synk))} kl. ${kl(new Date(S.synk))}.` : ""}</p>`;
}

function loginSide(besked) {
  $("#views").hidden = true; $("#mig").innerHTML = "";
  $("#app").innerHTML = `<section class="login"><h1>Hvem kører til svømning?</h1>
    <p class="lead">Log ind med den mail, du er tilføjet med. Du får et link på mail, og så er du inde.</p>
    ${besked ? `<p class="state" role="status">${besked}</p>` : ""}
    <form id="login"><label for="login-mail">Din mail</label>
      <input id="login-mail" name="email" type="email" inputmode="email" autocomplete="email" required>
      <button type="submit" class="btn btn--primary">Send login-kode</button></form></section>`;
}

// ── Handlinger ────────────────────────────────────────────────────────
async function gør(fn, args, ok) {
  try { S.fejl = ""; await api.rpc(fn, args); if (ok) ok(); await hent(); }
  catch (e) { S.fejl = e.message || "Noget gik galt"; await hent().catch(() => {}); }
  tegn();
}
function likeKnap(b, aid) {
  if (!b.besked_likes || b.email === "system") return "";
  const l = b.besked_likes, n = l.length, min = l.some(x => x.email === S.email);
  const hvem = l.map(x => x.navn || x.email).join(", ");
  if (b.email === S.email) return n ? `<p class="likes" title="${esc(hvem)}">👍 ${n} · ${esc(hvem)}</p>` : "";
  return `<button type="button" class="likebtn" data-a="like" data-b="${b.id}" data-aid="${aid}" aria-pressed="${min}" aria-label="${min ? "Fjern dit like" : "Synes godt om"}"${hvem ? ` title="${esc(hvem)}"` : ""}>👍${n ? ` ${n}` : ""}</button>`;
}
async function aabnTraad(aid) {
  try { S.traad[aid] = await api.beskeder(aid); } catch { S.traad[aid] = []; }
  if (S.aaben.has(aid)) tegn();
}

document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b || b.tagName === "SELECT") return;
  const aid = Number(b.dataset.aid), tid = Number(b.dataset.t);
  switch (b.dataset.a) {
    case "vis":
      if (b.classList.contains("lane")) { S.aaben.has(aid) ? S.aaben.delete(aid) : S.aaben.add(aid); }
      else { S.aaben.add(aid); if (location.hash && location.hash !== "#plan") location.hash = "plan"; }
      tegn(); if (S.aaben.has(aid)) { aabnTraad(aid); if (!b.classList.contains("lane")) document.getElementById(`d-${aid}`)?.scrollIntoView({ block: "start" }); }
      break;
    case "tag": return gør("tag_tur", { p_tur: tid });
    case "udbyd": return gør("udbyd_tur", { p_tur: tid });
    case "del": return gør("del_tur", { p_aktivitet: aid, p_udbyd: b.dataset.u });
    case "saml": return gør("saml_tur", { p_aktivitet: aid });
    case "kors": return gør("saet_koersel", { p_aktivitet: aid, p_valg: b.dataset.v || null });
    case "like": try { await api.rpc("like_besked", { p_besked: Number(b.dataset.b) }); } catch (x) { alert(x.message); } return aabnTraad(aid);
    case "note": S.noteForm.has(tid) ? S.noteForm.delete(tid) : S.noteForm.add(tid); tegn(); break;
    case "fjern": S.status = null; return gør("fjern_medlem", { p_email: b.dataset.e });
    case "adgang": return gør("saet_adgang", { p_email: b.dataset.e, p_hvad: b.dataset.k, p_til: b.getAttribute("aria-pressed") !== "true" });
    case "inviter": b.disabled = true; b.textContent = "Sender"; return inviter(b.dataset.e);
    case "logud": await api.logout(); location.reload(); break;
    case "skift": break;
  }
});

document.addEventListener("change", e => {
  const s = e.target;
  if (s.dataset.a === "tildel" && s.value) gør("tildel_tur", { p_tur: Number(s.dataset.t), p_familie: Number(s.value) });
  if (s.dataset.a === "skift") { api.skift(s.value); start(); }
});

document.addEventListener("submit", async e => {
  const f = e.target; e.preventDefault();
  if (f.id === "login") {
    const mail = f.email.value.trim().toLowerCase();
    try { await api.login(mail); kodeSide(mail); }
    catch (err) { loginSide(`Linket kunne ikke sendes: ${esc(err.message)}`); }
  } else if (f.classList.contains("noteform")) {
    const t = Number(f.dataset.t);
    gør("saet_note", { p_tur: t, p_hentes: f.hentes.value || null, p_klar: f.klar.value || null, p_note: f.note.value }, () => S.noteForm.delete(t));
  } else if (f.classList.contains("msgform")) {
    const aid = Number(f.dataset.aid), tekst = f.tekst.value.trim(); if (!tekst) return;
    const knap = f.querySelector("button"); knap.disabled = true;
    try { await api.skriv(aid, tekst, S.mig); S.nBesk[aid] = (S.nBesk[aid] || 0) + 1; await aabnTraad(aid); }
    catch (err) { S.fejl = err.message; tegn(); }
  } else if (f.classList.contains("grantform")) {
    const mail = f.dataset.e;
    await gør("gem_medlem", { p_email: mail, p_familie: f.familie.value ? Number(f.familie.value) : null, p_navn: f.navn.value, p_admin: false });
    if (!S.fejl) await inviter(mail);
  } else if (f.id === "nyt-medlem") {
    const mail = f.email.value.trim().toLowerCase(), send = f.inviter.checked;
    S.besked = "";
    await gør("gem_medlem", { p_email: mail, p_familie: f.familie.value ? Number(f.familie.value) : null, p_navn: f.navn.value, p_admin: f.admin.checked,
      p_koersel: f.koersel.checked, p_staevne: f.staevne.checked, p_holdleder: f.holdleder.checked && f.staevne.checked, p_camp: f.camp.checked });
    if (!S.fejl) { if (send) await inviter(mail); else { S.besked = `${mail} er tilføjet.`; await hentStatus(); } }
  }
});

window.addEventListener("hashchange", () => { if (!S.mig) return; if (location.hash === "#foraeldre") { S.status = null; S.besked = ""; } tegn(); });

// ── Stævne (holdleder) ───────────────────────────────────────────────
const PUNKTER = [
  { k: "mad", t: "Spist", min: 60 },
  { k: "opvarmning", t: "Varmet op", min: 45 },
  { k: "tis", t: "Tisset af", min: 20 },
  { k: "udstyr", t: "Hætte og briller", min: 15 },
  { k: "skammel", t: "Ved skamlen", min: 10 },
];
const ST = { valgt: null, imp: null, ret: null, besked: "" };
try { ST.valgt = Number(localStorage.getItem("staevne")) || null; } catch (e) {}

function aktuelStaevne() {
  const l = S.st?.staevner || [];
  if (!l.length) return null;
  return l.find(x => x.id === ST.valgt) || l.find(x => !x.start || new Date(x.start) > Date.now() - 864e5) || l.at(-1);
}
const svNavn = id => S.st.sv.find(x => x.id === id)?.navn ?? "?";
const fornavn = n => String(n).split(" ")[0];
const startMs = (l, s) => l.starttid ? new Date(l.starttid).getTime() + (s.forsinkelse_min || 0) * 6e4 : null;
const tjekket = (lid, k) => S.st.tjek.find(x => x.loeb_id === lid && x.punkt === k);
function omTid(ms) {
  const m = Math.round((ms - Date.now()) / 6e4);
  if (m <= -1) return `${-m} min siden`;
  if (m < 1) return "nu";
  if (m < 60) return `om ${m} min`;
  return `om ${Math.floor(m / 60)} t ${m % 60} min`;
}

function loebKort(l, s) {
  const ms = startMs(l, s), m = ms ? (ms - Date.now()) / 6e4 : null;
  const alle = PUNKTER.every(p => tjekket(l.id, p.k));
  const punkter = PUNKTER.map(p => {
    const x = tjekket(l.id, p.k);
    const tilstand = x ? "ok" : (m !== null && m <= p.min ? "nu" : "senere");
    const info = x ? `${esc(fornavn(x.af))} ${kl(new Date(x.tid))}` : (m !== null ? `${p.min} min før` : "");
    return `<button type="button" class="chk" data-s="${tilstand}" data-a="tjek" data-l="${l.id}" data-p="${p.k}" aria-pressed="${!!x}"${S.hl ? "" : " disabled"}>
      <span>${p.t}</span><small>${info}</small></button>`;
  }).join("");
  return `<li class="race${alle ? " ready" : ""}${m !== null && m <= 10 && !alle ? " urgent" : ""}">
    <div class="race-head">
      <div><p class="race-name">${esc(svNavn(l.svoemmer_id))}</p>
        <p class="race-ev">Løb ${l.loeb_nr ?? "?"}${l.disciplin ? `, ${esc(l.disciplin)}` : ""}</p></div>
      <div class="race-when"><b>${ms ? kl(new Date(ms)) : "Tid mangler"}</b><span>${ms ? omTid(ms) : ""}</span></div>
    </div>
    <p class="race-lane">Heat ${l.heat ?? "?"}, bane ${l.bane ?? "?"}${l.tilmeldt_tid ? `. Tilmeldt ${esc(l.tilmeldt_tid)}` : ""}${alle ? ". <b>Klar til start</b>" : ""}</p>
    <div class="chks">${punkter}</div>
    ${S.hl ? `<div class="race-tools"><button type="button" class="linkbtn dark" data-a="ret-loeb" data-l="${l.id}">Ret</button>
      <button type="button" class="linkbtn dark" data-a="slet-loeb" data-l="${l.id}">Slet</button></div>` : ""}
  </li>`;
}

function staevneSide() {
  const s = aktuelStaevne();
  if (!s) return `<div class="state"><h2>Ingen stævner</h2><p>Stævner hentes fra Holdsport, når aktivitetens navn indeholder "stævne".</p></div>`;
  const loeb = S.st.loeb.filter(l => l.staevne_id === s.id);
  const sv = S.st.sv.filter(x => x.staevne_id === s.id);
  const nu = Date.now();
  const sorter = (a, b) => (startMs(a, s) ?? 9e15) - (startMs(b, s) ?? 9e15) || (a.loeb_nr ?? 0) - (b.loeb_nr ?? 0);
  const kommende = loeb.filter(l => !startMs(l, s) || startMs(l, s) > nu - 5 * 6e4).sort(sorter);
  const faerdige = loeb.filter(l => startMs(l, s) && startMs(l, s) <= nu - 5 * 6e4).sort(sorter);
  const tilm = sv.filter(x => x.status === 1), fra = sv.filter(x => x.status === 2);
  const valg = S.st.staevner.length > 1 ? `<div class="tabs-row">${S.st.staevner.map(x =>
    `<button type="button" class="tab" data-a="vaelg-staevne" data-id="${x.id}" aria-pressed="${x.id === s.id}">${esc(x.navn)}${x.start ? ` ${dato(new Date(x.start))}` : ""}</button>`).join("")}</div>` : "";
  const forsink = s.forsinkelse_min ? `Stævnet er ${s.forsinkelse_min > 0 ? `${s.forsinkelse_min} min forsinket` : `${-s.forsinkelse_min} min foran`}. Tiderne er rettet.` : "Stævnet kører efter tidsplanen.";
  return `${valg}<section class="meet">
    <h2>${esc(s.navn)}</h2>
    <p class="meet-meta">${s.start ? `${DAG[new Date(s.start).getDay()]} ${dato(new Date(s.start))}. ` : ""}${esc(s.sted)}</p>
    ${s.info ? `<p class="note">${esc(s.info)}</p>` : ""}
    <div class="delay"><p>${forsink}</p>${S.hl ? `<div class="seg">
      <button type="button" data-a="forsink" data-v="-5">5 min foran</button>
      <button type="button" data-a="forsink" data-v="0" aria-pressed="${!s.forsinkelse_min}">Til tiden</button>
      <button type="button" data-a="forsink" data-v="5">+5 min</button>
      <button type="button" data-a="forsink" data-v="15">+15 min</button></div>` : ""}</div>
    ${ST.besked ? `<p class="state" role="status">${esc(ST.besked)}</p>` : ""}
    <h3 class="sec">Næste i vandet</h3>
    ${kommende.length ? `<ol class="races">${kommende.map(l => loebKort(l, s)).join("")}</ol>`
      : `<p class="muted">${loeb.length ? "Alle løb er svømmet." : "Ingen løb endnu. Indlæs heatlisten som PDF, eller tilføj løbene herunder."}</p>`}
    ${faerdige.length ? `<details class="done"><summary>Færdige løb (${faerdige.length})</summary><ol class="races">${faerdige.map(l => loebKort(l, s)).join("")}</ol></details>` : ""}
    <h3 class="sec">Svømmere (${tilm.length} tilmeldt${fra.length ? `, ${fra.length} frameldt` : ""})</h3>
    <ul class="swimmers">${sv.slice().sort((a, b) => (a.status === 2) - (b.status === 2) || a.navn.localeCompare(b.navn, "da")).map(x => {
      const n = loeb.filter(l => l.svoemmer_id === x.id).length;
      return `<li data-s="${x.status === 2 ? "fra" : "ok"}"><span>${esc(x.navn)}</span><span class="muted">${x.status === 2 ? "Frameldt" : x.status === 1 ? `${n} ${n === 1 ? "løb" : "løb"}` : "Ikke svaret"}</span></li>`; }).join("")}</ul>
    ${S.hl ? staevneVaerktoej(s, sv) : ""}
  </section>`;
}

function staevneVaerktoej(s, sv) {
  const imp = ST.imp && ST.imp.staevne === s.id ? `<div class="import"><h4>Fundet i heatlisten</h4>
    ${ST.imp.rk.length ? `<p class="muted">${ST.imp.rk.length} løb for holdets svømmere. Fjern fluebenet ved dem, der ikke skal med.</p>
    <ul class="imp-list">${ST.imp.rk.map((r, i) => `<li><label class="check"><input type="checkbox" id="imp-${i}" data-i="${i}" ${r.valgt ? "checked" : ""}>
      <span><b>${esc(svNavn(r.svoemmer_id))}</b> løb ${r.loeb_nr ?? "?"}${r.disciplin ? `, ${esc(r.disciplin)}` : ""}. Heat ${r.heat ?? "?"}, bane ${r.bane ?? "?"}${r.starttid ? `, kl. ${kl(new Date(r.starttid))}` : ", tid mangler"}</span></label></li>`).join("")}</ul>
    <button type="button" class="btn btn--primary" data-a="gem-import">Gem valgte løb</button>`
    : `<p class="muted">Fandt ingen af holdets svømmere i filen. Tjek at navnene i Holdsport svarer til heatlisten.</p>`}
    <button type="button" class="btn btn--secondary" data-a="luk-import">Luk</button></div>` : "";
  const r = ST.ret ? S.st.loeb.find(l => l.id === ST.ret) : null;
  const hhmmV = d => d ? `${String(new Date(d).getHours()).padStart(2, "0")}:${String(new Date(d).getMinutes()).padStart(2, "0")}` : "";
  return `<h3 class="sec">Holdleder</h3>
    <div class="tool"><label class="btn btn--primary filebtn">Indlæs heatliste (PDF)<input type="file" id="pdf-fil" accept="application/pdf,.pdf" hidden></label>
      <p class="muted">Heatlisten fra Swimify eller svømmetider.dk. Appen finder holdets svømmere og deres løb, heat, bane og tid.</p></div>
    <div class="tool"><label class="btn btn--secondary filebtn">Indlæs invitation (PDF)<input type="file" id="inv-fil" accept="application/pdf,.pdf" hidden></label>
      <p class="muted">${(s.program || []).length ? `Løbsprogrammet er indlæst med ${s.program.length} løb. Disciplinen udfyldes selv, når du skriver et løbsnummer.` : "Stævnets invitation med løbsprogrammet. Så udfyldes disciplinen selv ud fra løbsnummeret."}</p></div>
    ${imp}
    <form class="memberform" id="loeb-form"><h4>${r ? "Ret løb" : "Tilføj løb"}</h4>
      <label>Svømmer<select name="sv" id="lf-sv">${sv.filter(x => x.status !== 2).map(x => `<option value="${x.id}"${r && r.svoemmer_id === x.id ? " selected" : ""}>${esc(x.navn)}</option>`).join("")}</select></label>
      <label>Løb nr.<input type="text" inputmode="numeric" name="nr" id="lf-nr" value="${r?.loeb_nr ?? ""}" required></label>
      <label class="wide">Disciplin<input type="text" name="disc" id="lf-disc" value="${esc(r?.disciplin ?? "")}" placeholder="Fx 50 fri"></label>
      <label>Heat<input type="text" inputmode="numeric" name="heat" id="lf-heat" value="${r?.heat ?? ""}"></label>
      <label>Bane<input type="text" inputmode="numeric" name="bane" id="lf-bane" value="${r?.bane ?? ""}"></label>
      <label>Starttid<input type="time" name="tid" id="lf-tid" value="${hhmmV(r?.starttid)}"></label>
      <button type="submit" class="btn btn--primary">${r ? "Gem ændring" : "Tilføj løb"}</button>
      ${r ? `<button type="button" class="btn btn--secondary" data-a="annuller-ret">Annuller</button>` : ""}</form>
    <form class="memberform" id="sv-form"><h4>Tilføj svømmer</h4>
      <label class="wide">Navn<input type="text" name="navn" id="sf-navn" required autocomplete="off"></label>
      <button type="submit" class="btn btn--secondary">Tilføj</button></form>`;
}

// PDF: læs heatlisten i browseren med pdf.js og find holdets svømmere.
let pdfKlar;
function hentPdfJs() {
  return pdfKlar ||= new Promise((ok, fejl) => {
    const sc = document.createElement("script");
    sc.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    sc.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"; ok(); };
    sc.onerror = () => fejl(new Error("PDF-læseren kunne ikke hentes"));
    document.head.appendChild(sc);
  });
}
async function pdfLinjer(fil) {
  await hentPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: await fil.arrayBuffer() }).promise;
  const ud = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const items = (await (await pdf.getPage(n)).getTextContent()).items.filter(i => i.str.trim());
    const rk = new Map();
    for (const i of items) { const y = Math.round(i.transform[5] / 3); (rk.get(y) || rk.set(y, []).get(y)).push(i); }
    [...rk.entries()].sort((a, b) => b[0] - a[0]).forEach(([, l]) => ud.push(l.sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str).join(" ")));
  }
  return ud;
}
const norm = t => String(t).toLowerCase().normalize("NFC").replace(/[^a-zæøåäöüé0-9 ]/g, " ").split(/\s+/).filter(Boolean);
function tolkHeatliste(linjer, svoemmere, dag) {
  const ud = []; let nr = null, disc = "", heat = null, tid = null;
  const sv = svoemmere.map(x => ({ x, t: norm(x.navn) })).filter(x => x.t.length);
  for (const raa of linjer) {
    const l = raa.replace(/\s+/g, " ").trim();
    let m = l.match(/^(?:løb|event|øvelse)\s*(?:nr\.?\s*)?(\d{1,3})\b[\s,.:–-]*(.*)$/i);
    if (m) { nr = +m[1]; disc = m[2].replace(/\b(heat|startliste|heatliste)\b.*$/i, "").replace(/[–-]\s*$/, "").trim().slice(0, 60); heat = null; tid = null; continue; }
    m = l.match(/\bheat\s*(\d{1,3})\b(?:\s*(?:af|of|\/)\s*\d+)?(.*)$/i);
    if (m && !/^\d{1,2}\s/.test(l)) { heat = +m[1]; const t = m[2].match(/(\d{1,2})[.:](\d{2})/); tid = t ? [+t[1], +t[2]] : null; continue; }
    m = l.match(/^(\d{1,2})\.?\s+(.+)$/);
    if (!m || !nr) continue;
    const ord = norm(m[2]);
    const hit = sv.find(({ t }) => t.length >= 2 ? ord.includes(t[0]) && ord.includes(t.at(-1)) : ord.includes(t[0]));
    if (!hit) continue;
    const tt = m[2].match(/(?:\d{1,2}[.:])?\d{1,2},\d{2}/g);
    let st = null;
    if (tid && dag) { const d = new Date(dag); d.setHours(tid[0], tid[1], 0, 0); st = d.toISOString(); }
    ud.push({ svoemmer_id: hit.x.id, loeb_nr: nr, disciplin: disc, heat, bane: +m[1], starttid: st, tilmeldt_tid: tt ? tt.at(-1) : "", valgt: true });
  }
  const set = new Set(); return ud.filter(r => { const k = r.svoemmer_id + "|" + r.loeb_nr; if (set.has(k)) return false; set.add(k); return true; });
}

// Løbsprogram fra en invitation: "1 25 m ryg Piger C + D" eller "Løb 1 + 2 100 ryg Alle grupper".
function tolkProgram(linjer) {
  const ud = new Map();
  let forrige = "";
  for (const raa of linjer) {
    let l = raa.replace(/\s+/g, " ").trim();
    // Celler over to linjer: "50 m hanger/drivanker (D kan" + "17 Piger Alle" + "anvende finner)"
    if (/^(?:\d\s*x\s*)?\d{2,4}\s*m\b/i.test(l)) { forrige = l; continue; }
    const kort = l.match(/^(\d{1,3})\s+(?!(?:\d\s*x\s*)?\d{2,4}\s*m?\b)(.+)$/i);
    if (kort && forrige) l = `${kort[1]} ${forrige} ${kort[2]}`;
    forrige = "";
    const m = l.match(/^(?:løb\s*)?(\d{1,3})(?:\s*\+\s*(\d{1,3}))?\s+((?:\d\s*x\s*)?\d{2,4}\s*m?\b.*)$/i);
    if (!m || +m[1] > 99) continue;
    const disc = m[3].replace(/\s*\+\s*/g, " + ").trim().slice(0, 80);
    for (const n of [m[1], m[2]].filter(Boolean)) if (!ud.has(+n)) ud.set(+n, { nr: +n, disciplin: disc });
  }
  return [...ud.values()].sort((a, b) => a.nr - b.nr);
}

async function stHandling(fn, args, ok) {
  try { ST.besked = ""; await api.rpc(fn, args); if (ok) ok(); await hent(); }
  catch (e) { ST.besked = e.message || "Noget gik galt"; }
  tegn();
}

document.addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); if (!b || b.disabled) return;
  const s = aktuelStaevne();
  switch (b.dataset.a) {
    case "tjek": return stHandling("tjek_punkt", { p_loeb: +b.dataset.l, p_punkt: b.dataset.p, p_til: b.getAttribute("aria-pressed") !== "true" });
    case "forsink": { const v = +b.dataset.v; return stHandling("saet_forsinkelse", { p_staevne: s.id, p_min: v === 0 ? 0 : (s.forsinkelse_min || 0) + v }); }
    case "vaelg-staevne": ST.valgt = +b.dataset.id; try { localStorage.setItem("staevne", ST.valgt); } catch (e) {} ST.imp = null; return tegn();
    case "slet-loeb": return stHandling("slet_loeb", { p_loeb: +b.dataset.l });
    case "ret-loeb": ST.ret = +b.dataset.l; tegn(); document.getElementById("loeb-form")?.scrollIntoView({ block: "start" }); return;
    case "annuller-ret": ST.ret = null; return tegn();
    case "luk-import": ST.imp = null; return tegn();
    case "gem-import": return stHandling("gem_loeb", { p_staevne: s.id, p_loeb: ST.imp.rk.filter(r => r.valgt) },
      () => { ST.besked = `${ST.imp.rk.filter(r => r.valgt).length} løb er gemt.`; ST.imp = null; });
  }
});
document.addEventListener("change", async e => {
  const t = e.target;
  if (t.id === "pdf-fil" && t.files[0]) {
    const s = aktuelStaevne(); ST.besked = "Læser heatlisten"; tegn();
    try {
      const linjer = await pdfLinjer(t.files[0]);
      const sv = S.st.sv.filter(x => x.staevne_id === s.id && x.status !== 2);
      const prog = s.program || [];
      ST.imp = { staevne: s.id, rk: tolkHeatliste(linjer, sv, s.start).map(r => ({ ...r, disciplin: r.disciplin || prog.find(p => p.nr === r.loeb_nr)?.disciplin || "" })) }; ST.besked = "";
    } catch (err) { ST.besked = `Filen kunne ikke læses: ${err.message}`; }
    tegn();
  }
  if (t.closest(".imp-list") && t.dataset.i) ST.imp.rk[+t.dataset.i].valgt = t.checked;
  if (t.id === "inv-fil" && t.files[0]) {
    const s = aktuelStaevne(); ST.besked = "Læser invitationen"; tegn();
    try {
      const prog = tolkProgram(await pdfLinjer(t.files[0]));
      if (!prog.length) { ST.besked = "Fandt ikke noget løbsprogram i filen."; tegn(); return; }
      await stHandling("gem_program", { p_staevne: s.id, p_program: prog }, () => { ST.besked = `Løbsprogrammet er indlæst: ${prog.length} løb.`; });
    } catch (err) { ST.besked = `Filen kunne ikke læses: ${err.message}`; tegn(); }
  }
});
document.addEventListener("input", e => {
  if (e.target.id !== "lf-nr") return;
  const s = aktuelStaevne(), p = (s?.program || []).find(x => x.nr === +e.target.value), disc = document.getElementById("lf-disc");
  if (p && disc && !disc.dataset.rørt) disc.value = p.disciplin;
});
document.addEventListener("input", e => { if (e.target.id === "lf-disc") e.target.dataset.rørt = "1"; });
document.addEventListener("submit", e => {
  const f = e.target, s = aktuelStaevne();
  if (f.id === "loeb-form") {
    e.preventDefault();
    let st = null;
    if (f.tid.value && s.start) { const d = new Date(s.start); const [h, m] = f.tid.value.split(":"); d.setHours(+h, +m, 0, 0); st = d.toISOString(); }
    const r = { svoemmer_id: +f.sv.value, loeb_nr: f.nr.value.trim(), disciplin: f.disc.value.trim(), heat: f.heat.value.trim(), bane: f.bane.value.trim(), starttid: st };
    const gammel = ST.ret ? S.st.loeb.find(l => l.id === ST.ret) : null;
    const efter = () => { ST.ret = null; ST.besked = "Løbet er gemt."; };
    if (gammel && (gammel.svoemmer_id !== r.svoemmer_id || String(gammel.loeb_nr) !== String(r.loeb_nr)))
      return stHandling("slet_loeb", { p_loeb: gammel.id }, null).then(() => stHandling("gem_loeb", { p_staevne: s.id, p_loeb: [r] }, efter));
    return stHandling("gem_loeb", { p_staevne: s.id, p_loeb: [r] }, efter);
  }
  if (f.id === "sv-form") { e.preventDefault(); return stHandling("tilfoej_svoemmer", { p_staevne: s.id, p_navn: f.navn.value }, () => { ST.besked = "Svømmeren er tilføjet."; }); }
});
// Opdater nedtællinger hvert halve minut, når stævnefanen er åben.
setInterval(() => {
  if (location.hash === "#staevne" && S.mig && !document.activeElement?.matches("input, textarea, select")) tegn();
}, 30000);

// ── Camp (kun holdledere) ────────────────────────────────────────────
const CP = { del: "taelling", taelling: null, barn: null, ret: null, pakBarn: null, besked: "", retCamp: false };
try { CP.del = localStorage.getItem("campdel") || "taelling"; } catch (e) {}
const STANDARD_PAKKE = ["Badetøj", "Håndklæde", "Badehætte", "Svømmebriller", "Badetøfler", "Drikkedunk", "Sovepose eller dyne", "Hovedpude", "Toilettaske", "Tøj til alle dage", "Indendørssko", "Udendørstøj", "Medicin (hvis relevant)"];
const dagNavn = d => `${DAG[d.getDay()]} ${dato(d)}`;
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hm = d => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const telLink = t => { const n = String(t).replace(/[^\d+]/g, ""); return n ? `<a href="tel:${esc(n)}">${esc(t)}</a>` : esc(t); };

function campSide() {
  const C = S.camp, c = C.camp;
  if (!c) return `<section class="meet"><h2>Camp</h2><p class="meet-meta">Der er ingen camp endnu. Den kommer fra Holdsport, når en aktivitet har "camp" i navnet, eller du opretter den her.</p>
    ${CP.besked ? `<p class="state" role="status">${esc(CP.besked)}</p>` : ""}${campForm(null)}</section>`;
  const dele = [["taelling", "Tælling"], ["program", "Program"], ["boern", "Børn"], ["vaerelser", "Værelser"], ["pakke", "Pakkeliste"]];
  const aktive = C.boern.filter(b => b.status !== 2);
  return `<section class="meet">
    <h2>${esc(c.navn)}</h2>
    <p class="meet-meta">${c.start ? dagNavn(new Date(c.start)) : ""}${c.slut ? ` til ${dagNavn(new Date(c.slut)).toLowerCase()}` : ""}${c.sted ? `. ${esc(c.sted)}` : ""}. ${aktive.length} børn.</p>
    ${c.info ? `<p class="note">${esc(c.info)}</p>` : ""}
    <button type="button" class="linkbtn dark" data-a="c-retcamp">${CP.retCamp ? "Luk" : "Ret camp"}</button>
    ${CP.retCamp ? campForm(c) : ""}
    <div class="tabs-row" role="group" aria-label="Camp">${dele.map(([k, t]) => `<button type="button" class="tab" data-a="c-del" data-k="${k}" aria-pressed="${CP.del === k}">${t}</button>`).join("")}</div>
    ${CP.besked ? `<p class="state" role="status">${esc(CP.besked)}</p>` : ""}
    ${({ taelling: cTaelling, program: cProgram, boern: cBoern, vaerelser: cVaerelser, pakke: cPakke })[CP.del]()}
  </section>`;
}

function campForm(c) {
  const d = x => x ? ymd(new Date(x)) : "";
  return `<form class="memberform" id="c-campform"><h4>${c ? "Ret camp" : "Opret camp"}</h4>
    <label class="wide">Navn<input type="text" name="navn" id="cc-navn" value="${esc(c?.navn ?? "")}" required></label>
    <label>Fra<input type="date" name="fra" id="cc-fra" value="${d(c?.start)}"></label>
    <label>Til<input type="date" name="til" id="cc-til" value="${d(c?.slut)}"></label>
    <label class="wide">Sted<input type="text" name="sted" id="cc-sted" value="${esc(c?.sted ?? "")}"></label>
    <label class="wide">Info<input type="text" name="info" id="cc-info" value="${esc(c?.info ?? "")}"></label>
    <button type="submit" class="btn btn--primary">${c ? "Gem" : "Opret camp"}</button></form>`;
}

function cTaelling() {
  const C = S.camp, aktive = C.boern.filter(b => b.status !== 2);
  const t = C.taelling.find(x => x.id === CP.taelling) || C.taelling[0];
  const ny = `<form class="countform" id="c-taelform"><label for="ct-navn">Ny tælling</label>
    <input type="text" id="ct-navn" name="navn" list="ct-forslag" placeholder="Fx Afgang, Bussen, Sengetid" required>
    <datalist id="ct-forslag">${["Afgang", "I bussen", "Ankomst", "Før træning", "Efter træning", "Spisning", "Sengetid", "Hjemrejse"].map(x => `<option value="${x}">`).join("")}</datalist>
    <button type="submit" class="btn btn--primary">Start tælling</button></form>`;
  if (!t) return ny + `<p class="muted">Start en tælling, og tryk på hvert barn, efterhånden som du ser dem.</p>`;
  const her = new Set(C.tjek.filter(x => x.taelling_id === t.id).map(x => x.barn_id));
  const mangler = aktive.filter(b => !her.has(b.id)), til = aktive.filter(b => her.has(b.id));
  return `${ny}
    ${C.taelling.length > 1 ? `<label class="assign">Tælling<select data-a="c-valgtael">${C.taelling.map(x => `<option value="${x.id}"${x.id === t.id ? " selected" : ""}>${esc(x.navn)} ${dato(new Date(x.oprettet))} kl. ${kl(new Date(x.oprettet))}</option>`).join("")}</select></label>` : ""}
    <div class="count ${mangler.length ? "" : "all"}"><b>${til.length} af ${aktive.length}</b><span>${mangler.length ? `Mangler: ${mangler.map(b => esc(fornavn(b.navn))).join(", ")}` : "Alle er her"}</span></div>
    <p class="muted">${esc(t.navn)}, startet kl. ${kl(new Date(t.oprettet))}${t.af ? ` af ${esc(t.af)}` : ""}. Tryk på et barn for at krydse af.</p>
    <ul class="kidgrid">${[...mangler, ...til].map(b => `<li><button type="button" class="kidbtn" data-a="c-tael" data-b="${b.id}" data-t="${t.id}" aria-pressed="${her.has(b.id)}">
      <span>${esc(b.navn)}</span><small>${her.has(b.id) ? "Her" : "Mangler"}${b.vaerelse ? `, værelse ${esc(b.vaerelse)}` : ""}</small></button></li>`).join("")}</ul>
    <button type="button" class="linkbtn dark" data-a="c-slettael" data-t="${t.id}">Slet denne tælling</button>`;
}

function cProgram() {
  const C = S.camp, nu = Date.now(), dage = new Map();
  for (const p of C.program) { const k = ymd(new Date(p.start)); (dage.get(k) || dage.set(k, []).get(k)).push(p); }
  const naeste = C.program.find(p => new Date(p.slut || p.start).getTime() >= nu);
  const dflt = C.camp.start ? ymd(new Date(Math.max(Date.now(), new Date(C.camp.start).getTime()))) : ymd(new Date());
  return `${[...dage.entries()].map(([k, l]) => `<section class="week"><h2>${dagNavn(new Date(l[0].start))}</h2><ul class="prog">${l.map(p => {
      const s = new Date(p.start), e = p.slut ? new Date(p.slut) : null, igang = s <= nu && (e ? e >= nu : s.getTime() + 36e5 >= nu);
      return `<li class="${igang ? "now" : p === naeste ? "next" : ""}"><span class="pt">${kl(s)}${e ? `–${kl(e)}` : ""}</span>
        <span class="pm"><b>${esc(p.titel)}</b>${igang ? " (nu)" : p === naeste ? " (næste)" : ""}${p.sted ? `<br><span class="muted">${esc(p.sted)}</span>` : ""}${p.note ? `<br>${esc(p.note)}` : ""}</span>
        <button type="button" class="linkbtn dark" data-a="c-sletprog" data-id="${p.id}" aria-label="Slet ${esc(p.titel)}">Slet</button></li>`; }).join("")}</ul></section>`).join("")
    || `<p class="muted">Programmet er tomt. Tilføj punkter herunder.</p>`}
    <form class="memberform" id="c-progform"><h4>Tilføj til programmet</h4>
      <label>Dag<input type="date" name="dag" id="cp-dag" value="${dflt}" required></label>
      <label>Fra<input type="time" name="fra" id="cp-fra" required></label>
      <label>Til<input type="time" name="til" id="cp-til"></label>
      <label>Hvad<input type="text" name="titel" id="cp-titel" placeholder="Fx Træning, Frokost" required></label>
      <label class="wide">Sted<input type="text" name="sted" id="cp-sted"></label>
      <label class="wide">Note<input type="text" name="note" id="cp-note"></label>
      <button type="submit" class="btn btn--primary">Tilføj</button></form>`;
}

function cBoern() {
  const C = S.camp;
  const l = C.boern.slice().sort((a, b) => (a.status === 2) - (b.status === 2) || a.navn.localeCompare(b.navn, "da"));
  return `<p class="muted">Tryk på et barn for at se og rette oplysninger. Kun holdledere kan se dem.</p>
    <ul class="kids camp-kids">${l.map(b => {
      const aaben = CP.barn === b.id, mark = [b.allergier && "Allergi", b.medicin && "Medicin", b.hensyn && "Hensyn"].filter(Boolean);
      return `<li class="ckid${b.status === 2 ? " off" : ""}"><button type="button" class="ckid-head" data-a="c-barn" data-b="${b.id}" aria-expanded="${aaben}">
        <b>${esc(b.navn)}</b><span>${b.status === 2 ? "Frameldt" : mark.map(m => `<em class="flag">${m}</em>`).join("")}</span></button>
        ${aaben ? `<div class="ckid-body">
          <dl><dt>Forælder</dt><dd>${esc(b.foraelder_navn) || "Ikke udfyldt"}${b.foraelder_tlf ? `, ${telLink(b.foraelder_tlf)}` : ""}</dd>
          <dt>Allergier</dt><dd>${esc(b.allergier) || "Ingen noteret"}</dd><dt>Medicin</dt><dd>${esc(b.medicin) || "Ingen noteret"}</dd>
          <dt>Særlige hensyn</dt><dd>${esc(b.hensyn) || "Ingen noteret"}</dd><dt>Værelse</dt><dd>${esc(b.vaerelse) || "Ikke fordelt"}</dd></dl>
          <form class="memberform cb-form" data-b="${b.id}"><h4>Ret oplysninger</h4>
            <label>Forælder<input type="text" name="fn" id="cb-fn-${b.id}" value="${esc(b.foraelder_navn)}"></label>
            <label>Telefon<input type="tel" name="ft" id="cb-ft-${b.id}" value="${esc(b.foraelder_tlf)}"></label>
            <label class="wide">Allergier<input type="text" name="al" id="cb-al-${b.id}" value="${esc(b.allergier)}"></label>
            <label class="wide">Medicin<input type="text" name="me" id="cb-me-${b.id}" value="${esc(b.medicin)}"></label>
            <label class="wide">Særlige hensyn<input type="text" name="he" id="cb-he-${b.id}" value="${esc(b.hensyn)}"></label>
            <button type="submit" class="btn btn--primary">Gem</button>
            <button type="button" class="btn btn--secondary" data-a="c-sletbarn" data-b="${b.id}">Fjern fra campen</button></form></div>` : ""}</li>`; }).join("")}</ul>
    <form class="memberform" id="c-barnform"><h4>Tilføj barn</h4>
      <label class="wide">Navn<input type="text" name="navn" id="cn-navn" required autocomplete="off"></label>
      <button type="submit" class="btn btn--secondary">Tilføj</button></form>`;
}

function cVaerelser() {
  const C = S.camp, aktive = C.boern.filter(b => b.status !== 2);
  const rum = [...new Set(aktive.map(b => b.vaerelse).filter(Boolean))].sort((a, b) => a.localeCompare(b, "da", { numeric: true }));
  const grupper = [...rum.map(r => [r, aktive.filter(b => b.vaerelse === r)]), ["", aktive.filter(b => !b.vaerelse)]].filter(([, l]) => l.length);
  return `<p class="muted">Skriv et værelse ud for hvert barn. Børn med samme værelse samles.</p>
    <datalist id="rum-liste">${rum.map(r => `<option value="${esc(r)}">`).join("")}</datalist>
    ${grupper.map(([r, l]) => `<section class="week"><h2>${r ? `Værelse ${esc(r)}` : "Uden værelse"} (${l.length})</h2><ul class="rooms">${l.map(b =>
      `<li><span>${esc(b.navn)}</span><input type="text" list="rum-liste" class="rum" id="rum-${b.id}" data-b="${b.id}" value="${esc(b.vaerelse)}" placeholder="Værelse" aria-label="Værelse for ${esc(b.navn)}"></li>`).join("")}</ul></section>`).join("")}`;
}

function cPakke() {
  const C = S.camp, aktive = C.boern.filter(b => b.status !== 2);
  const barn = aktive.find(b => b.id === CP.pakBarn);
  const pakket = (bid, pid) => C.pakket.some(x => x.barn_id === bid && x.punkt_id === pid);
  const status = aktive.map(b => [b, C.pakke.filter(p => pakket(b.id, p.id)).length]);
  return `${C.pakke.length ? "" : `<p class="muted">Pakkelisten er tom.</p><button type="button" class="btn btn--secondary" data-a="c-stdpakke">Brug standardliste</button>`}
    ${C.pakke.length ? `<h3 class="sec">Tjek et barns taske</h3>
      <label class="assign">Barn<select data-a="c-pakbarn"><option value="">Vælg barn</option>${aktive.map(b => `<option value="${b.id}"${b.id === CP.pakBarn ? " selected" : ""}>${esc(b.navn)}</option>`).join("")}</select></label>
      ${barn ? `<ul class="kidgrid">${C.pakke.map(p => `<li><button type="button" class="kidbtn" data-a="c-pak" data-p="${p.id}" data-b="${barn.id}" aria-pressed="${pakket(barn.id, p.id)}"><span>${esc(p.tekst)}</span><small>${pakket(barn.id, p.id) ? "Pakket" : "Mangler"}</small></button></li>`).join("")}</ul>` : ""}
      <h3 class="sec">Overblik</h3><ul class="swimmers">${status.map(([b, n]) => `<li data-s="${n === C.pakke.length ? "ok" : "fra"}"><span>${esc(b.navn)}</span><span class="muted">${n} af ${C.pakke.length}</span></li>`).join("")}</ul>` : ""}
    <h3 class="sec">Pakkeliste</h3>
    <ul class="prog">${C.pakke.map(p => `<li><span class="pm">${esc(p.tekst)}</span><button type="button" class="linkbtn dark" data-a="c-sletpunkt" data-id="${p.id}" aria-label="Slet ${esc(p.tekst)}">Slet</button></li>`).join("")}</ul>
    <form class="countform" id="c-pakform"><label for="cpk-tekst">Tilføj til pakkelisten</label>
      <input type="text" id="cpk-tekst" name="tekst" required><button type="submit" class="btn btn--secondary">Tilføj</button></form>`;
}

async function cGør(fn, besked) {
  try { CP.besked = ""; await fn(); if (besked) CP.besked = besked; await hent(); }
  catch (e) { CP.besked = e.message || "Noget gik galt"; }
  tegn();
}
const campId = () => S.camp.camp?.id;

document.addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  const d = b.dataset, T = (op, t, x, m) => api.tabel(op, t, x, m);
  switch (d.a) {
    case "c-del": CP.del = d.k; CP.besked = ""; try { localStorage.setItem("campdel", d.k); } catch (e) {} return tegn();
    case "c-retcamp": CP.retCamp = !CP.retCamp; return tegn();
    case "c-barn": CP.barn = CP.barn === +d.b ? null : +d.b; return tegn();
    case "c-tael": return cGør(() => b.getAttribute("aria-pressed") === "true"
      ? T("delete", "camp_tjek", null, { taelling_id: +d.t, barn_id: +d.b })
      : T("insert", "camp_tjek", { taelling_id: +d.t, barn_id: +d.b, af: S.mig.navn }));
    case "c-slettael": CP.taelling = null; return cGør(() => T("delete", "camp_taelling", null, { id: +d.t }), "Tællingen er slettet.");
    case "c-sletprog": return cGør(() => T("delete", "camp_program", null, { id: +d.id }));
    case "c-sletbarn": CP.barn = null; return cGør(() => T("delete", "camp_boern", null, { id: +d.b }), "Barnet er fjernet fra campen.");
    case "c-pak": return cGør(() => b.getAttribute("aria-pressed") === "true"
      ? T("delete", "camp_pakket", null, { punkt_id: +d.p, barn_id: +d.b })
      : T("insert", "camp_pakket", { punkt_id: +d.p, barn_id: +d.b }));
    case "c-sletpunkt": return cGør(() => T("delete", "camp_pakkeliste", null, { id: +d.id }));
    case "c-stdpakke": return cGør(() => T("insert", "camp_pakkeliste", STANDARD_PAKKE.map((t, i) => ({ camp_id: campId(), tekst: t, sortering: i }))), "Standardlisten er tilføjet. Ret den til efter behov.");
  }
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.a === "c-valgtael") { CP.taelling = +t.value; tegn(); }
  if (t.dataset.a === "c-pakbarn") { CP.pakBarn = +t.value || null; tegn(); }
  if (t.classList.contains("rum")) cGør(() => api.tabel("update", "camp_boern", { vaerelse: t.value.trim() }, { id: +t.dataset.b }));
});
document.addEventListener("submit", e => {
  const f = e.target, T = (op, t, x, m) => api.tabel(op, t, x, m);
  const dag = (d, tid) => { if (!d) return null; const [y, m, dd] = d.split("-").map(Number); const [h, mi] = (tid || "00:00").split(":").map(Number); return new Date(y, m - 1, dd, h, mi).toISOString(); };
  if (f.id === "c-campform") {
    e.preventDefault();
    const r = { navn: f.navn.value.trim(), start: dag(f.fra.value, "08:00"), slut: dag(f.til.value, "18:00"), sted: f.sted.value.trim(), info: f.info.value.trim() };
    CP.retCamp = false;
    return cGør(() => campId() ? T("update", "camps", r, { id: campId() }) : T("insert", "camps", r), campId() ? "Campen er gemt." : "Campen er oprettet.");
  }
  if (f.id === "c-taelform") { e.preventDefault(); CP.taelling = null; return cGør(() => T("insert", "camp_taelling", { camp_id: campId(), navn: f.navn.value.trim(), af: S.mig.navn })); }
  if (f.id === "c-progform") { e.preventDefault(); return cGør(() => T("insert", "camp_program", { camp_id: campId(), start: dag(f.dag.value, f.fra.value), slut: f.til.value ? dag(f.dag.value, f.til.value) : null, titel: f.titel.value.trim(), sted: f.sted.value.trim(), note: f.note.value.trim() })); }
  if (f.id === "c-barnform") { e.preventDefault(); return cGør(() => T("insert", "camp_boern", { camp_id: campId(), navn: f.navn.value.trim(), status: 1 }), "Barnet er tilføjet."); }
  if (f.classList.contains("cb-form")) { e.preventDefault(); return cGør(() => T("update", "camp_boern", { foraelder_navn: f.fn.value.trim(), foraelder_tlf: f.ft.value.trim(), allergier: f.al.value.trim(), medicin: f.me.value.trim(), hensyn: f.he.value.trim() }, { id: +f.dataset.b }), "Oplysningerne er gemt."); }
  if (f.id === "c-pakform") { e.preventDefault(); return cGør(() => T("insert", "camp_pakkeliste", { camp_id: campId(), tekst: f.tekst.value.trim(), sortering: S.camp.pakke.length })); }
});

// ── Notifikationer ──────────────────────────────────────────────────
function notifPanel() {
  const l = S.notif || [];
  const tid = x => { const d = new Date(x); return `${dato(d)} kl. ${kl(d)}`; };
  return `<section class="notif" aria-label="Notifikationer"><h2>Notifikationer</h2>
    ${l.length ? `<ul class="nlist">${l.map(n => `<li class="${n.laest ? "" : "ny"}"><p>${esc(n.tekst)}</p><p class="muted">${tid(n.oprettet)}</p></li>`).join("")}</ul>`
      : `<p class="muted">Ingen notifikationer endnu. Du får besked her, når nogen tager en ledig eller udbudt tur.</p>`}
    <p class="muted">Vil du have beskederne på telefonen, når appen er lukket? Slå push-beskeder til under <a href="#indstillinger" data-a="notif">Indstillinger</a>.</p>
    <button type="button" class="linkbtn dark" data-a="notif">Luk</button></section>`;
}
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  if (b.dataset.a === "notif") {
    S.visNotif = !S.visNotif;
    if (S.visNotif && S.notif.some(n => !n.laest)) { try { await api.rpc("laes_notifikationer", {}); } catch (x) {} }
    else if (!S.visNotif) S.notif.forEach(n => { n.laest = true; });
    header(); tegn();
  }
});

// ── Sponsorkonto ────────────────────────────────────────────────────
const SP = { fam: null, besked: "" };
const harSponsor = () => !!S.mig?.admin;   // kun admin ser sponsorfanerne
const kr = n => Number(n).toLocaleString("da-DK", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " kr.";
const saldo = fid => S.sponsor.filter(p => p.familie_id === fid).reduce((s, p) => s + Number(p.beloeb), 0);
function sponsorSide() {
  const admin = !!S.mig.admin;
  const fid = S.mig.familie_id;   // kun jeres eget barn
  const f = S.fam[fid];
  const post = S.sponsor.filter(p => p.familie_id === fid);
  const s = saldo(fid);
  return `<section class="sponsor"><h2>Sponsorkonto${f ? ` for ${esc(f.barn)}` : ""}</h2>
    ${f ? `<div class="spsaldo"><p>${esc(f.barn)} har stående</p><p class="big${s < 0 ? " neg" : ""}">${kr(s)}</p></div>
    ${SP.besked ? `<p class="state" role="status">${esc(SP.besked)}</p>` : ""}
    <h3>Bevægelser</h3>
    ${post.length ? `<ul class="sprows">${post.map(p => `<li><span class="d">${dato(new Date(p.dato + "T12:00"))}</span><span class="t">${esc(p.tekst || "Uden tekst")}</span>
      <b class="${Number(p.beloeb) < 0 ? "neg" : ""}">${Number(p.beloeb) > 0 ? "+" : ""}${kr(p.beloeb)}</b>
      ${admin ? `<button type="button" class="linkbtn dark" data-a="sp-slet" data-id="${p.id}" aria-label="Slet ${esc(p.tekst)}">Slet</button>` : ""}</li>`).join("")}</ul>`
      : `<p class="muted">Ingen bevægelser endnu.</p>`}
    ${admin ? `<form class="memberform" id="sp-form" data-f="${fid}"><h4>Ny bevægelse for ${esc(f.barn)}</h4>
      <label>Dato<input type="date" name="dato" id="sp-dato" value="${ymd(new Date())}" required></label>
      <label>Beløb<input type="text" name="beloeb" id="sp-beloeb" inputmode="decimal" placeholder="Fx 500 eller -250" required></label>
      <label class="wide">Tekst<input type="text" name="tekst" id="sp-tekst" placeholder="Fx Sponsor, Camp Tommerup"></label>
      <p class="muted wide">Plus er penge ind på kontoen. Minus er penge brugt.</p>
      <button type="submit" class="btn btn--primary">Tilføj</button></form>` : ""}`
    : `<p class="muted">Der er intet barn knyttet til dit login.</p>`}</section>`;
}
async function spGør(fn, besked) {
  try { SP.besked = ""; await fn(); SP.besked = besked || ""; await hent(); } catch (e) { SP.besked = e.message || "Noget gik galt"; }
  tegn();
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  if (b.dataset.a === "sp-fam") { SP.fam = +b.dataset.f; SP.besked = ""; tegn(); }
  if (b.dataset.a === "sp-slet") spGør(() => api.tabel("delete", "sponsor_posteringer", null, { id: +b.dataset.id }), "Bevægelsen er slettet.");
});
document.addEventListener("submit", e => {
  const f = e.target; if (f.id !== "sp-form") return;
  e.preventDefault();
  const beloeb = Number(f.beloeb.value.replace(/\s|kr\.?/gi, "").replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(beloeb) || !beloeb) { SP.besked = "Skriv et beløb, fx 500 eller -250."; return tegn(); }
  spGør(() => api.tabel("insert", "sponsor_posteringer", { familie_id: +f.dataset.f, dato: f.dato.value, beloeb, tekst: f.tekst.value.trim(), af: S.mig.navn }), "Bevægelsen er tilføjet.");
});

// ── Login med kode (virker også i appen på hjemmeskærmen) ───────────
function kodeSide(mail, fejl) {
  $("#app").innerHTML = `<section class="login"><h1>Tjek din mail</h1>
    <p class="lead">Vi har sendt en mail til ${esc(mail)}. Skriv koden fra mailen her. Du kan også trykke på linket i mailen.</p>
    ${fejl ? `<p class="state error" role="alert">${esc(fejl)}</p>` : ""}
    <form id="kode" data-mail="${esc(mail)}"><label for="kode-felt">Kode fra mailen</label>
      <input id="kode-felt" name="kode" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required>
      <button type="submit" class="btn btn--primary">Log ind</button></form>
    <button type="button" class="linkbtn dark" data-a="ny-kode">Brug en anden mail eller send en ny kode</button></section>`;
  $("#kode-felt").focus();
}
document.addEventListener("submit", async e => {
  const f = e.target; if (f.id !== "kode") return;
  e.preventDefault();
  const mail = f.dataset.mail;
  try { await api.verify(mail, f.kode.value.replace(/\D/g, "")); start(); }
  catch (err) { kodeSide(mail, /expired|invalid/i.test(err.message) ? "Koden er forkert eller udløbet. Prøv igen, eller send en ny kode." : err.message); }
});
document.addEventListener("click", e => { if (e.target.closest('[data-a="ny-kode"]')) loginSide(); });

// ── Indstillinger: hjemmeskærm, push-beskeder og opdatering ─────────
const VERSION = "202701021000";
const PUSH_TYPER = [
  ["tur_taget", "Når nogen tager en ledig eller udbudt tur"],
  ["tur_ledig", "Når en tur bliver ledig"],
  ["besked", "Nye beskeder i trådene"],
  ["frameldt", "Når et barn melder fra til en tur, I kører"],
];
const ER_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const ER_ANDROID = /android/i.test(navigator.userAgent);
const INSTALLERET = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const PU = { sub: undefined, travl: false, besked: "" };
let installPrompt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; if (location.hash === "#indstillinger") tegn(); });
window.addEventListener("appinstalled", () => { installPrompt = null; if (location.hash === "#indstillinger") tegn(); });

const kanPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function pushStatus() {
  if (!kanPush() || api.demo) { PU.sub = null; return; }
  try {
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, n) => setTimeout(() => n(new Error("timeout")), 8000))]);
    PU.sub = await reg.pushManager.getSubscription();
  } catch { PU.sub = null; }
  if (location.hash === "#indstillinger") tegn();
}
const b64 = s => { const p = "=".repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, c => c.charCodeAt(0)); };
const enhed = () => ER_IOS ? "iPhone" : ER_ANDROID ? "Android" : "Computer";

async function slaaPushTil() {
  PU.travl = true; PU.besked = ""; tegn();
  try {
    const svar = await Notification.requestPermission();
    if (svar !== "granted") throw new Error("Du sagde nej til beskeder. Du kan slå det til igen i telefonens indstillinger.");
    const { publicKey } = await fetch(`${C.supabaseUrl}/functions/v1/push`).then(r => { if (!r.ok) throw new Error("Push er ikke sat op i Supabase endnu."); return r.json(); });
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
    const j = sub.toJSON();
    await api.rpc("gem_push", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_enhed: enhed() });
    PU.sub = sub; PU.besked = "Push-beskeder er slået til på denne telefon.";
  } catch (e) { PU.besked = e.message || "Push kunne ikke slås til."; }
  PU.travl = false; tegn();
}
async function slaaPushFra() {
  PU.travl = true; tegn();
  try { const ep = PU.sub?.endpoint; await PU.sub?.unsubscribe(); if (ep) await api.rpc("slet_push", { p_endpoint: ep }); PU.sub = null; PU.besked = "Push-beskeder er slået fra på denne telefon."; }
  catch (e) { PU.besked = e.message; }
  PU.travl = false; tegn();
}

function installVejledning() {
  const ios = `<details${ER_IOS ? " open" : ""}><summary>iPhone og iPad</summary><ol class="steps">
      <li>Åbn siden i <b>Safari</b>.</li>
      <li>Tryk på <b>Del-knappen</b> (firkanten med en pil op) nederst på skærmen.</li>
      <li>Rul ned og vælg <b>Føj til hjemmeskærm</b>.</li>
      <li>Tryk <b>Tilføj</b>.</li>
      <li>Åbn Svømmekørsel fra ikonet, og log ind med koden fra mailen.</li></ol></details>`;
  const android = `<details${ER_ANDROID ? " open" : ""}><summary>Android</summary><ol class="steps">
      <li>Åbn siden i <b>Chrome</b>.</li>
      <li>Tryk på <b>de tre prikker</b> øverst til højre.</li>
      <li>Vælg <b>Installer app</b> eller <b>Føj til startskærm</b>.</li>
      <li>Tryk <b>Installer</b>, og åbn Svømmekørsel fra ikonet.</li></ol></details>`;
  return ER_ANDROID ? android + ios : ios + android;
}

function indstillinger() {
  const inst = INSTALLERET(), koersel = S.adg.koersel && S.mig?.familie_id;
  const valgt = S.mig?.push_typer ?? PUSH_TYPER.map(x => x[0]);
  let push;
  if (api.demo) push = `<p class="muted">Push kan ikke prøves i demoen.</p>`;
  else if (ER_IOS && !inst) push = `<p>På iPhone virker push-beskeder kun, når appen er lagt på hjemmeskærmen og åbnet derfra. Følg vejledningen ovenfor, og kom tilbage hertil i appen.</p>`;
  else if (!kanPush()) push = `<p>Denne browser kan ikke modtage push-beskeder. Brug Chrome på Android eller appen på hjemmeskærmen på iPhone.</p>`;
  else if (Notification.permission === "denied") push = `<p>Beskeder er blokeret for Svømmekørsel. Slå dem til i telefonens indstillinger under Notifikationer, og kom tilbage hertil.</p>`;
  else if (PU.sub === undefined) push = `<p class="muted">Tjekker …</p>`;
  else push = PU.sub
    ? `<p class="ok">Push-beskeder er slået til på denne telefon.</p><button type="button" class="btn" data-a="push-fra"${PU.travl ? " disabled" : ""}>Slå push-beskeder fra</button>`
    : `<p>Push-beskeder er slået fra på denne telefon.</p><button type="button" class="btn btn--primary" data-a="push-til"${PU.travl ? " disabled" : ""}>Slå push-beskeder til</button>`;
  return `<section class="settings"><h2>Indstillinger</h2>
    <section><h3>Læg appen på hjemmeskærmen</h3>
      ${inst ? `<p class="ok">Appen er lagt på din hjemmeskærm.</p>` : `
        ${installPrompt ? `<button type="button" class="btn btn--primary" data-a="installer">Installer appen</button>` : ""}
        ${installVejledning()}
        <p class="note">Har du lagt appen på hjemmeskærmen før den 29. december 2026? Så slet det gamle ikon og læg appen på igen. Ellers kan den ikke få push-beskeder.</p>`}
    </section>
    ${koersel ? `<section><h3>Push-beskeder</h3>
      ${PU.besked ? `<p class="state" role="status">${esc(PU.besked)}</p>` : ""}
      ${push}
      <fieldset class="accfs pushvalg"><legend>Hvilke beskeder vil du have?</legend>
        ${PUSH_TYPER.map(([k, t]) => `<label class="chkline"><input type="checkbox" data-a="push-type" value="${k}"${valgt.includes(k) ? " checked" : ""}> ${t}</label>`).join("")}
        <p class="muted">Valget gælder alle dine telefoner. Beskederne står også under Notifikationer øverst i appen.</p></fieldset>
    </section>` : ""}
    <section><h3>Opdatering</h3>
      <p class="muted">Version ${VERSION.slice(6, 8)}.${VERSION.slice(4, 6)}.${VERSION.slice(0, 4)} kl. ${VERSION.slice(8, 10)}.${VERSION.slice(10, 12)}</p>
      <button type="button" class="btn" data-a="tjek-opdatering">Søg efter opdatering</button>
    </section></section>`;
}

document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  switch (b.dataset.a) {
    case "push-til": return slaaPushTil();
    case "push-fra": return slaaPushFra();
    case "installer": if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice.catch(() => {}); installPrompt = null; tegn(); } return;
    case "tjek-opdatering": { const ny = await tjekVersion(); if (!ny) b.textContent = "Du har den nyeste version"; return; }
    case "opdater-nu": return opdaterNu();
    case "luk-info": try { localStorage.setItem("info-push-1", "1"); } catch {} return visOpdatering();
  }
});
document.addEventListener("change", async e => {
  const t = e.target; if (t.dataset.a !== "push-type") return;
  const typer = [...document.querySelectorAll('[data-a="push-type"]:checked')].map(x => x.value);
  try { await api.rpc("saet_push_typer", { p_typer: typer }); if (S.mig) S.mig.push_typer = typer; }
  catch (err) { PU.besked = err.message; tegn(); }
});

// ── Ny version af appen ─────────────────────────────────────────────
let nyVersion = false;
async function tjekVersion() {
  try {
    const { v } = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" }).then(r => r.json());
    nyVersion = !!v && v > VERSION;
  } catch {}
  visOpdatering();
  return nyVersion;
}
async function opdaterNu() {
  try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch {}
  location.reload();
}
function visOpdatering() {
  const el = $("#opdatering"); if (!el) return;
  let info = false; try { info = !localStorage.getItem("info-push-1"); } catch {}
  if (nyVersion) {
    el.innerHTML = `<div class="update" role="status"><p><b>Der er kommet en ny version af appen.</b></p><button type="button" class="btn btn--primary" data-a="opdater-nu">Opdater nu</button></div>`;
  } else if (info && S.mig && !INSTALLERET() && !api.demo) {
    el.innerHTML = `<div class="update" role="status"><p><b>Nyt: push-beskeder.</b> Læg appen på hjemmeskærmen for at få dem. Har du lagt den der før, så slet det gamle ikon og læg appen på igen.</p>
      <a class="btn btn--primary" href="#indstillinger" data-a="luk-info">Vis mig hvordan</a> <button type="button" class="linkbtn dark" data-a="luk-info">Luk</button></div>`;
  } else { el.innerHTML = ""; el.hidden = true; return; }
  el.hidden = false;
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(r => r.update()).catch(() => {});
setInterval(tjekVersion, 10 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tjekVersion(); });

// ── Sponsorvisning: en side om barnet, som kan deles med sponsorer ──
// Mål, resultater og opslag kommer på den delte side.
// Sponsorer og beviser/medaljer er kun synlige for familien selv.
const SV = { data: null, henter: false, besked: "", fejl: "" };
const BEVIS_TYPER = { medalje: "Medalje", staevnebevis: "Stævnebevis", sponsorbevis: "Sponsorbevis", diplom: "Diplom", andet: "Andet" };
const bevisLink = t => new URL(`bevis.html?b=${t}`, location.href.split("#")[0]).href;
const svLink = () => SV.data?.side ? new URL(`side.html?l=${SV.data.side.token}`, location.href.split("#")[0]).href : "";
async function hentSv() {
  if (SV.henter) return; SV.henter = true;
  try { SV.data = await api.hentSv(); SV.fejl = ""; } catch (e) { SV.fejl = e.message; }
  SV.henter = false; tegn();
}
const dk = d => d ? dato(new Date(d + "T12:00")) : "";
const svLikes = (emne, id) => { const n = SV.data?.likes?.[emne + id]; return n ? ` <span class="svlikes" title="Likes fra sponsorer">👍 ${n}</span>` : ""; };
function sponsorvisning() {
  if (api.demo || !api.hentSv) return `<section class="sv"><h2>Sponsorvisning</h2><p class="muted">Sponsorvisningen kan ikke prøves i demoen.</p></section>`;
  if (!SV.data) { if (!SV.fejl) hentSv(); return `<section class="sv"><h2>Sponsorvisning</h2><p class="${SV.fejl ? "state error" : "muted"}">${SV.fejl ? esc(SV.fejl) : "Henter …"}</p></section>`; }
  const d = SV.data, s = d.side, barn = esc(S.fam[S.mig.familie_id]?.barn || "");
  const slet = (t, id, hvad) => `<button type="button" class="linkbtn dark" data-a="sv-slet" data-t="${t}" data-id="${id}" aria-label="Slet ${esc(hvad)}">Slet</button>`;
  return `<section class="sv"><h2>Sponsorvisning</h2>
    <p class="intro">En side om ${barn}, som I kan dele med sponsorer, familie og venner. Mål, resultater og opslag kommer på den delte side. Sponsorer og beviser kan kun I selv se.</p>
    ${SV.besked ? `<p class="state" role="status">${esc(SV.besked)}</p>` : ""}

    <section class="svbox"><h3>Del siden</h3>
      <label class="chkline"><input type="checkbox" data-a="sv-aktiv"${s.aktiv ? " checked" : ""}> Siden er delt, så linket virker</label>
      ${s.aktiv ? `<p class="svlink"><a href="${svLink()}" target="_blank" rel="noopener">${esc(svLink())}</a></p>
        <div class="row"><button type="button" class="btn btn--primary" data-a="sv-del">Del linket</button>
        <button type="button" class="btn" data-a="sv-kopier">Kopier linket</button>
        <button type="button" class="linkbtn dark" data-a="sv-nyt-link">Lav et nyt link</button></div>
        <p class="muted">Alle med linket kan se siden. Laver I et nyt link, holder det gamle op med at virke.</p>`
      : `<p class="muted">Slå den til, når I vil dele siden. Indtil da kan ingen andre se den.</p>`}
    </section>

    <form class="memberform svform" id="sv-side"><h3 class="wide">Overskrift og tekst</h3>
      <label class="wide">Overskrift<input name="overskrift" value="${esc(s.overskrift)}" placeholder="Fx ${barn} svømmer mod DM"></label>
      <label class="wide">Tekst om ${barn}<textarea name="intro" rows="4" placeholder="Hvem er ${barn}, hvor længe har han eller hun svømmet, og hvad går sponsorpengene til?">${esc(s.intro)}</textarea></label>
      <button type="submit" class="btn btn--primary">Gem</button></form>

    <section class="svbox"><h3>Mål</h3>
      ${d.maal.length ? `<ul class="svlist">${d.maal.map(m => `<li><label class="chkline"><input type="checkbox" data-a="sv-naaet" data-id="${m.id}"${m.naaet ? " checked" : ""}> <span class="${m.naaet ? "done" : ""}">${esc(m.tekst)}</span>${svLikes("maal", m.id)}</label>${slet("sponsor_maal", m.id, m.tekst)}</li>`).join("")}</ul>` : `<p class="muted">Ingen mål endnu.</p>`}
      <form class="inline-form" id="sv-maal"><label class="vh" for="sv-maal-t">Nyt mål</label><input id="sv-maal-t" name="tekst" placeholder="Fx under 40 sek på 50 m fri" required><button type="submit" class="btn">Tilføj</button></form>
    </section>

    <section class="svbox"><h3>Resultater</h3>
      ${d.resultater.length ? `<ul class="svlist">${d.resultater.map(r => `<li><span><b>${esc(r.disciplin || "Løb")}</b> ${esc(r.tid)}${r.placering ? ` · nr. ${esc(r.placering)}` : ""}<br><span class="muted">${esc(r.staevne)} · ${dk(r.dato)}${r.note ? ` · ${esc(r.note)}` : ""}</span>${svLikes("resultat", r.id)}</span>${slet("sponsor_resultater", r.id, r.disciplin)}</li>`).join("")}</ul>` : `<p class="muted">Ingen resultater endnu.</p>`}
      <form class="memberform" id="sv-res">
        <label>Dato<input type="date" name="dato" value="${ymd(new Date())}" required></label>
        <label>Stævne<input name="staevne" placeholder="Fx Klubmesterskab" required></label>
        <label>Disciplin<input name="disciplin" placeholder="Fx 50 m fri" required></label>
        <label>Tid<input name="tid" placeholder="Fx 41,22"></label>
        <label>Placering<input name="placering" inputmode="numeric" placeholder="Fx 2"></label>
        <label>Note<input name="note" placeholder="Fx ny personlig rekord"></label>
        <button type="submit" class="btn btn--primary">Tilføj resultat</button></form>
    </section>

    <section class="svbox"><h3>Opslag og billeder</h3>
      <form class="memberform" id="sv-opslag">
        <label class="wide">Tekst<textarea name="tekst" rows="3" placeholder="Fx Første træning på camp i Tommerup"></textarea></label>
        <label>Dato<input type="date" name="dato" value="${ymd(new Date())}"></label>
        <label>Billede<input type="file" name="billede" accept="image/*"></label>
        <button type="submit" class="btn btn--primary">Læg op</button></form>
      ${d.opslag.length ? `<ul class="svposts">${d.opslag.map(o => `<li>${o.billede ? `<img src="${esc(o.billede)}" alt="" loading="lazy">` : ""}<p>${esc(o.tekst)}</p><p class="muted">${dk(o.dato)}${svLikes("opslag", o.id)} ${slet("sponsor_opslag", o.id, "opslag")}</p></li>`).join("")}</ul>` : ""}
    </section>

    <section class="svbox privat"><h3>Beviser og medaljer <span class="tag">Kun jer</span></h3>
      ${d.beviser.length ? `<ul class="svgrid">${d.beviser.map(b => `<li>${b.billede ? `<img src="${esc(b.billede)}" alt="${esc(b.titel)}" loading="lazy">` : `<div class="noimg">${BEVIS_TYPER[b.type]}</div>`}<p><b>${esc(b.titel || BEVIS_TYPER[b.type])}</b><br><span class="muted">${BEVIS_TYPER[b.type]} · ${dk(b.dato)}</span></p>${slet("sponsor_beviser", b.id, b.titel)}</li>`).join("")}</ul>` : `<p class="muted">Ingen beviser endnu.</p>`}
      <form class="memberform" id="sv-bevis">
        <label>Type<select name="type">${Object.entries(BEVIS_TYPER).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label>Titel<input name="titel" placeholder="Fx Guld, 50 m fri"></label>
        <label>Dato<input type="date" name="dato" value="${ymd(new Date())}"></label>
        <label>Billede<input type="file" name="billede" accept="image/*"></label>
        <button type="submit" class="btn btn--primary">Gem bevis</button></form>
    </section>

    <form class="memberform svbox" id="sv-bevisinfo"><h3 class="wide">Til sponsorbeviset <span class="tag">Kun på beviset</span></h3>
      <p class="muted wide">Det her står på det bevis, hver sponsor kan udskrive. Alder beregnes ud fra fødselsdatoen, og selve datoen vises ikke.</p>
      ${s.bevis_billede ? `<img class="wide bevisfoto" src="${esc(s.bevis_billede)}" alt="Billede til beviset">` : ""}
      <label>Fulde navn<input name="fulde_navn" value="${esc(s.fulde_navn || "")}" placeholder="Fx ${barn} Hansen"></label>
      <label>Fødselsdato<input type="date" name="foedselsdato" value="${esc(s.foedselsdato || "")}"></label>
      <label>Klub<input name="klub" value="${esc(s.klub || "")}" placeholder="Fx Vestbrøndby Svømmeklub"></label>
      <label>Yndlingsdisciplin<input name="yndlingsdisciplin" value="${esc(s.yndlingsdisciplin || "")}" placeholder="Fx 50 m fri"></label>
      <label class="wide">Om ${barn}, og hvorfor ${barn} er glad for at svømme<textarea name="bevis_tekst" rows="4" placeholder="Fx ${barn} har svømmet siden 5-årsalderen og elsker fællesskabet på holdet …">${esc(s.bevis_tekst || "")}</textarea></label>
      <label class="wide">${s.bevis_billede ? "Skift billede" : "Billede af " + barn}<input type="file" name="billede" accept="image/*"></label>
      <button type="submit" class="btn btn--primary">Gem</button></form>

    <section class="svbox privat"><h3>Sponsorer <span class="tag">Kun jer</span></h3>
      ${d.sponsorer.length ? `<ul class="svlist">${d.sponsorer.map(x => { const aar = Math.max(1, new Date().getFullYear() - (x.siden_aar || new Date().getFullYear()) + 1); return `<li class="sprow">${x.logo ? `<img class="splogo${/hvid|white|negativ/i.test(x.logo) ? " lys" : ""}" src="${esc(x.logo)}" alt="Logo for ${esc(x.navn)}" referrerpolicy="no-referrer">` : ""}<span><b>${esc(x.navn)}</b>${x.beloeb != null ? ` · ${kr(x.beloeb)}` : ""}<br><span class="muted">${aar === 1 ? "Ny sponsor i år" : `Fast støtte i ${aar} år (siden ${x.siden_aar})`}${x.kontakt || x.note ? " · " + esc([x.kontakt, x.note].filter(Boolean).join(" · ")) : ""}</span></span>
        <span class="row">${x.token ? `<a class="btn" href="${bevisLink(x.token)}" target="_blank" rel="noopener">Sponsorbevis</a><button type="button" class="linkbtn dark" data-a="sv-del-bevis" data-t="${x.token}" data-n="${esc(x.navn)}">Send link</button>` : ""}<label class="linkbtn dark logoknap">${x.logo ? "Skift logo" : "Tilføj logo"}<input type="file" accept="image/png,image/jpeg,image/webp" data-a="sv-logo" data-id="${x.id}" hidden></label>${slet("sponsorer", x.id, x.navn)}</span></li>`; }).join("")}</ul>
        <p class="muted">I alt ${kr(d.sponsorer.reduce((a, x) => a + Number(x.beloeb || 0), 0))} fra ${d.sponsorer.length} sponsor${d.sponsorer.length === 1 ? "" : "er"}.</p>` : `<p class="muted">Ingen sponsorer endnu.</p>`}
      <form class="memberform" id="sv-sponsor">
        <label>Navn<input name="navn" placeholder="Fx Bager Hansen" required></label>
        <label>Beløb<input name="beloeb" inputmode="decimal" placeholder="Fx 500"></label>
        <label>Kontakt<input name="kontakt" placeholder="Telefon eller mail"></label>
        <label>Note<input name="note" placeholder="Fx betalt, tak sendt"></label>
        <label>Sponsor siden (år)<input name="siden_aar" type="number" inputmode="numeric" min="2000" max="${new Date().getFullYear()}" value="${new Date().getFullYear()}"></label>
        <button type="submit" class="btn btn--primary">Tilføj sponsor</button></form>
      <p class="muted">Hver sponsor har sit eget link til et sponsorbevis, som de kan udskrive. Beviset viser aldrig beløb eller andre sponsorer.</p>
    </section></section>`;
}

// Billeder gøres mindre på telefonen, før de sendes.
async function lilleBillede(fil) {
  const img = await createImageBitmap(fil).catch(() => null);
  if (!img) throw new Error("Billedet kunne ikke læses. Prøv et JPG eller PNG.");
  const maks = fil.type === "image/png" ? 1200 : 1600, k = Math.min(1, maks / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  // PNG beholdes som PNG, så et udklippet billede bevarer sin gennemsigtige baggrund.
  const png = fil.type === "image/png";
  return new Promise(r => c.toBlob(r, png ? "image/png" : "image/jpeg", png ? undefined : 0.85));
}
async function svGør(fn, besked) {
  SV.besked = "Gemmer …"; tegn();
  try { await fn(); SV.data = await api.hentSv(); SV.besked = besked || ""; }
  catch (e) { SV.besked = e.message || "Noget gik galt"; }
  tegn();
}
const fid = () => S.mig.familie_id;
document.addEventListener("submit", e => {
  const f = e.target, id = f.id; if (!id.startsWith("sv-")) return;
  e.preventDefault();
  const v = n => (f[n]?.value || "").trim();
  const billede = async () => f.billede?.files?.[0] ? api.upload(fid(), await lilleBillede(f.billede.files[0])) : "";
  if (id === "sv-side") svGør(() => api.tabel("update", "sponsor_sider", { overskrift: v("overskrift"), intro: v("intro"), opdateret: new Date().toISOString() }, { familie_id: fid() }), "Gemt.");
  if (id === "sv-maal") svGør(() => api.tabel("insert", "sponsor_maal", { familie_id: fid(), tekst: v("tekst") }), "Målet er tilføjet.");
  if (id === "sv-res") svGør(() => api.tabel("insert", "sponsor_resultater", { familie_id: fid(), dato: v("dato"), staevne: v("staevne"), disciplin: v("disciplin"), tid: v("tid"), placering: v("placering"), note: v("note") }), "Resultatet er tilføjet.");
  if (id === "sv-opslag") {
    if (!v("tekst") && !f.billede.files[0]) { SV.besked = "Skriv en tekst eller vælg et billede."; return tegn(); }
    svGør(async () => api.tabel("insert", "sponsor_opslag", { familie_id: fid(), dato: v("dato") || ymd(new Date()), tekst: v("tekst"), billede: await billede() }), "Opslaget er lagt op.");
  }
  if (id === "sv-bevis") svGør(async () => api.tabel("insert", "sponsor_beviser", { familie_id: fid(), type: v("type"), titel: v("titel"), dato: v("dato") || ymd(new Date()), billede: await billede() }), "Beviset er gemt.");
  if (id === "sv-sponsor") {
    const b = v("beloeb") ? Number(v("beloeb").replace(/\s|kr\.?/gi, "").replace(/\./g, "").replace(",", ".")) : null;
    if (b !== null && !Number.isFinite(b)) { SV.besked = "Beløbet skal være et tal, fx 500."; return tegn(); }
    const siden = parseInt(v("siden_aar"), 10) || new Date().getFullYear();
    svGør(() => api.tabel("insert", "sponsorer", { familie_id: fid(), navn: v("navn"), beloeb: b, kontakt: v("kontakt"), note: v("note"), siden_aar: siden }), "Sponsoren er tilføjet.");
  }
  if (id === "sv-bevisinfo") {
    svGør(async () => {
      const data = { fulde_navn: v("fulde_navn"), foedselsdato: v("foedselsdato") || null, klub: v("klub"), yndlingsdisciplin: v("yndlingsdisciplin"), bevis_tekst: v("bevis_tekst"), opdateret: new Date().toISOString() };
      const url = await billede(); if (url) data.bevis_billede = url;
      return api.tabel("update", "sponsor_sider", data, { familie_id: fid() });
    }, "Oplysningerne til sponsorbeviset er gemt.");
  }
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.dataset.a === "sv-aktiv") svGør(() => api.tabel("update", "sponsor_sider", { aktiv: t.checked }, { familie_id: fid() }), t.checked ? "Siden er delt." : "Siden er ikke længere delt.");
  if (t.dataset.a === "sv-logo" && t.files?.[0]) svGør(async () => api.tabel("update", "sponsorer", { logo: await api.upload(fid(), await lilleBillede(t.files[0])) }, { id: +t.dataset.id }), "Logoet er gemt og står nu på sponsorens bevis.");
  if (t.dataset.a === "sv-naaet") svGør(() => api.tabel("update", "sponsor_maal", { naaet: t.checked }, { id: +t.dataset.id }), t.checked ? "Flot, målet er nået." : "");
});
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  if (b.dataset.a === "sv-slet") { if (confirm("Vil du slette den?")) svGør(() => api.tabel("delete", b.dataset.t, null, { id: +b.dataset.id }), "Slettet."); }
  if (b.dataset.a === "sv-nyt-link") { if (confirm("Det gamle link holder op med at virke. Vil du lave et nyt?")) svGør(() => api.rpc("nyt_sponsor_link", {}), "Der er lavet et nyt link."); }
  if (b.dataset.a === "sv-del-bevis") {
    const url = bevisLink(b.dataset.t), barn = S.fam[fid()]?.barn?.split(" ")[0] || "";
    if (navigator.share) { try { await navigator.share({ title: "Sponsorbevis", text: `Tak fordi du støtter ${barn}. Her er dit sponsorbevis, som du kan udskrive:`, url }); } catch {} }
    else { try { await navigator.clipboard.writeText(url); SV.besked = `Linket til ${b.dataset.n}s sponsorbevis er kopieret.`; } catch {} tegn(); }
  }
  if (b.dataset.a === "sv-kopier") { try { await navigator.clipboard.writeText(svLink()); SV.besked = "Linket er kopieret."; } catch { SV.besked = "Kunne ikke kopiere. Tryk og hold på linket i stedet."; } tegn(); }
  if (b.dataset.a === "sv-del") {
    const barn = S.fam[fid()]?.barn?.split(" ")[0] || "";
    if (navigator.share) { try { await navigator.share({ title: `${barn} svømmer`, text: `Følg ${barn} på svømmeholdet`, url: svLink() }); } catch {} }
    else { try { await navigator.clipboard.writeText(svLink()); SV.besked = "Linket er kopieret."; } catch {} tegn(); }
  }
});

// ── Kalender: uge og måned, filtre og abonnement til Google/Outlook/iPhone ──
const KTYPER = [["traening", "Træning"], ["staevne", "Stævner"], ["camp", "Camp"], ["andet", "Andet"]];
const K = (() => {
  let f = null; try { f = JSON.parse(localStorage.getItem("kal-filter") || "null"); } catch {}
  return { vis: "uge", dato: new Date(), dag: null, typer: new Set(f?.typer || KTYPER.map(x => x[0])), mine: !!f?.mine, data: {}, henter: new Set(), token: null, besked: "" };
})();
const gemKFilter = () => { try { localStorage.setItem("kal-filter", JSON.stringify({ typer: [...K.typer], mine: K.mine })); } catch {} };
const mandag = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const plusDage = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const sammeDag = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const MDR_LANG = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
const DAG_KORT = ["man", "tir", "ons", "tor", "fre", "lør", "søn"];
function kPeriode() {
  if (K.vis === "uge") { const f = mandag(K.dato); return [f, plusDage(f, 7)]; }
  const f = mandag(new Date(K.dato.getFullYear(), K.dato.getMonth(), 1)); return [f, plusDage(f, 42)];
}
function typeAf(navn) {
  return /stævne|mesterskab|cup/i.test(navn) ? "staevne" : /camp|lejr/i.test(navn) ? "camp" : /træning/i.test(navn) ? "traening" : "andet";
}
// Uden databasefunktionen (demo, eller før opdatering 10) bygges kalenderen ud fra planen.
function kFraPlan(fra, til) {
  return S.akt.filter(a => a.s >= fra && a.s < til).map(a => {
    const ture = S.ture[a.id] || [];
    return { id: "a" + a.id, aid: a.id, navn: a.navn, s: a.s, e: a.e, sted: a.sted || "", aflyst: a.aflyst, type: typeAf(a.navn),
      koersel: S.adg.koersel ? ture.map(t => (t.retning === "begge" ? "" : RET[t.retning] + ": ") + (ledig(t) ? "Ledig" : famNavn(t.familie_id) + "s familie")).join(", ") : null,
      min_tur: ture.some(erMin) };
  });
}
async function kHent() {
  const [fra, til] = kPeriode(), n = ymd(fra) + K.vis;
  if (K.data[n] || K.henter.has(n)) return;
  K.henter.add(n);
  try {
    const r = api.kalender ? await api.kalender(fra.toISOString(), til.toISOString()) : null;
    K.data[n] = r ? r.map(x => ({ ...x, aid: x.id[0] === "a" ? +x.id.slice(1) : null, s: new Date(x.start), e: new Date(x.slut) })) : kFraPlan(fra, til);
  } catch { K.data[n] = kFraPlan(fra, til); }
  K.henter.delete(n);
  if ((location.hash || "").startsWith("#kalender")) tegn();
}
const kSynlig = x => K.typer.has(x.type) && (!K.mine || x.min_tur);
function kEvent(x, kort) {
  const t = `${kl(x.s)}${kort ? "" : `–${kl(x.e)}`}`;
  return `<li class="kev" data-type="${x.type}"${x.aflyst ? ' data-aflyst="1"' : ""}>
    ${x.aid && S.adg.koersel ? `<button type="button" class="kevbtn" data-a="kal-vis" data-aid="${x.aid}">` : `<div class="kevbtn">`}
      <span class="kt">${t}</span><span class="kn">${x.aflyst ? "Aflyst: " : ""}${esc(x.navn)}</span>
      ${!kort && x.sted ? `<span class="ks">${esc(x.sted)}</span>` : ""}
      ${!kort && x.koersel ? `<span class="kk${x.min_tur ? " min" : ""}">${x.min_tur ? "Du kører · " : ""}${esc(x.koersel)}</span>` : ""}
    ${x.aid && S.adg.koersel ? "</button>" : "</div>"}</li>`;
}
function kalenderSide() {
  const [fra] = kPeriode(), n = ymd(fra) + K.vis, data = K.data[n];
  if (!data) kHent();
  const liste = (data || []).filter(kSynlig), idag = new Date();
  const titel = K.vis === "uge" ? `Uge ${ugeNr(fra)} · ${dato(fra)} – ${dato(plusDage(fra, 6))}` : `${MDR_LANG[K.dato.getMonth()][0].toUpperCase()}${MDR_LANG[K.dato.getMonth()].slice(1)} ${K.dato.getFullYear()}`;
  const filtre = `<div class="kfilter" role="group" aria-label="Vis i kalenderen">
    ${KTYPER.map(([k, t]) => `<button type="button" class="chip" data-a="kal-type" data-k="${k}" data-type="${k}" aria-pressed="${K.typer.has(k)}">${t}</button>`).join("")}
    ${S.adg.koersel ? `<button type="button" class="chip" data-a="kal-mine" aria-pressed="${K.mine}">Kun mine kørsler</button>` : ""}</div>`;
  let krop;
  if (!data) krop = `<p class="muted">Henter …</p>`;
  else if (K.vis === "uge") {
    krop = `<ol class="kweek">${[0, 1, 2, 3, 4, 5, 6].map(i => {
      const d = plusDage(fra, i), ev = liste.filter(x => sammeDag(x.s, d));
      return `<li class="kday${sammeDag(d, idag) ? " idag" : ""}"><h3><span>${DAG[d.getDay()]}</span> ${dato(d)}</h3>
        ${ev.length ? `<ul class="kevs">${ev.map(x => kEvent(x)).join("")}</ul>` : `<p class="muted tom">Intet</p>`}</li>`;
    }).join("")}</ol>`;
  } else {
    const dag = K.dag && new Date(K.dag);
    krop = `<div class="kmonth" role="grid" aria-label="${titel}">
      <div class="kmhead" role="row">${DAG_KORT.map(d => `<span role="columnheader">${d}</span>`).join("")}</div>
      <div class="kmgrid">${Array.from({ length: 42 }, (_, i) => {
        const d = plusDage(fra, i), ev = liste.filter(x => sammeDag(x.s, d)), ude = d.getMonth() !== K.dato.getMonth();
        return `<button type="button" role="gridcell" class="kcell${ude ? " ude" : ""}${sammeDag(d, idag) ? " idag" : ""}${dag && sammeDag(d, dag) ? " valgt" : ""}" data-a="kal-dag" data-d="${ymd(d)}" aria-label="${d.getDate()}. ${MDR_LANG[d.getMonth()]}, ${ev.length} aktiviteter">
          <span class="num">${d.getDate()}</span><span class="knames">${ev.slice(0, 3).map(x => `<b data-type="${x.type}"${x.min_tur ? ' class="min"' : ""}>${kl(x.s)} ${esc(x.navn)}</b>`).join("")}${ev.length > 3 ? `<small>+${ev.length - 3} mere</small>` : ""}</span><span class="dots">${ev.slice(0, 4).map(x => `<i data-type="${x.type}"${x.min_tur ? ' class="min"' : ""}></i>`).join("")}${ev.length > 4 ? "+" : ""}</span></button>`;
      }).join("")}</div></div>
      ${dag ? `<section class="kdagvis"><h3>${DAG[dag.getDay()]} ${dato(dag)}</h3>${(() => { const ev = liste.filter(x => sammeDag(x.s, dag)); return ev.length ? `<ul class="kevs">${ev.map(x => kEvent(x)).join("")}</ul>` : `<p class="muted">Intet denne dag.</p>`; })()}</section>` : `<p class="muted">Tryk på en dag for at se aktiviteterne.</p>`}`;
  }
  return `<section class="kal"><h2>Kalender</h2>
    <div class="ktop">
      <div class="seg" role="group" aria-label="Visning"><button type="button" data-a="kal-vis-som" data-v="uge" aria-pressed="${K.vis === "uge"}">Uge</button><button type="button" data-a="kal-vis-som" data-v="maaned" aria-pressed="${K.vis === "maaned"}">Måned</button></div>
      <div class="knav"><button type="button" class="btn" data-a="kal-flyt" data-n="-1" aria-label="Forrige">‹</button><button type="button" class="btn" data-a="kal-idag">I dag</button><button type="button" class="btn" data-a="kal-flyt" data-n="1" aria-label="Næste">›</button></div>
    </div>
    <p class="ktitel">${titel}</p>
    ${filtre}
    ${krop}
    ${kAbonnement()}</section>`;
}

// ── Abonnement og fil ─────────────────────────────────────────────
const kFeed = () => {
  if (!K.token || !C.supabaseUrl) return "";
  const p = new URLSearchParams({ t: K.token, typer: [...K.typer].join(",") }); if (K.mine) p.set("mine", "1");
  return `${C.supabaseUrl}/functions/v1/Kalender?${p}`;
};
function kAbonnement() {
  if (api.demo) return `<section class="kabo"><h3>Hent kalenderen</h3><p class="muted">Kan ikke prøves i demoen.</p></section>`;
  if (K.token === null) { K.token = ""; api.rpc("mit_kalender_token", {}).then(t => { K.token = t || ""; if ((location.hash || "").startsWith("#kalender")) tegn(); }).catch(() => {}); }
  const url = kFeed(), webcal = url.replace(/^https?:/, "webcal:");
  return `<section class="kabo"><h3>Hent kalenderen</h3>
    <p class="muted">Abonnér på kalenderen, så den opdaterer sig selv i din egen kalender. Den følger dine valg ovenfor${S.adg.koersel ? ", også Kun mine kørsler" : ""}. Google og Outlook henter nyt et par gange i døgnet.</p>
    ${K.besked ? `<p class="state" role="status">${esc(K.besked)}</p>` : ""}
    ${url ? `<div class="row">
      <a class="btn btn--primary" href="https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}" target="_blank" rel="noopener">Google Kalender</a>
      <a class="btn" href="https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent("Svømmekørsel VG5")}" target="_blank" rel="noopener">Outlook</a>
      <a class="btn" href="https://outlook.office.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent("Svømmekørsel VG5")}" target="_blank" rel="noopener">Outlook (arbejde)</a>
      <a class="btn" href="${webcal}">iPhone og Mac</a></div>
      <div class="row"><button type="button" class="btn" data-a="kal-kopier">Kopier link</button><button type="button" class="btn" data-a="kal-fil">Hent som fil (.ics)</button>
      <button type="button" class="linkbtn dark" data-a="kal-nyt-link">Lav et nyt link</button></div>
      <p class="muted">Linket er personligt. Del det ikke. Laver du et nyt link, holder det gamle op med at virke.</p>`
      : `<p class="muted">Henter dit link …</p><button type="button" class="btn" data-a="kal-fil">Hent som fil (.ics)</button>`}</section>`;
}
function kIcs(liste) {
  const e = s => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  const u = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""), st = u(new Date());
  const l = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Svoemmekoersel//VG5//DA", "X-WR-CALNAME:Svømmekørsel VG5"];
  for (const x of liste) l.push("BEGIN:VEVENT", `UID:${x.id}@svoemmekoersel`, `DTSTAMP:${st}`, `DTSTART:${u(x.s)}`, `DTEND:${u(x.e)}`,
    `SUMMARY:${e((x.aflyst ? "AFLYST: " : "") + (x.min_tur ? "Du kører · " : "") + x.navn)}`, ...(x.sted ? [`LOCATION:${e(x.sted)}`] : []),
    ...(x.koersel ? [`DESCRIPTION:${e("Kørsel: " + x.koersel)}`] : []), "END:VEVENT");
  l.push("END:VCALENDAR"); return l.join("\r\n");
}
async function kHentFil() {
  const fra = plusDage(new Date(), -7), til = plusDage(new Date(), 180);
  let r; try { r = api.kalender ? (await api.kalender(fra.toISOString(), til.toISOString())).map(x => ({ ...x, s: new Date(x.start), e: new Date(x.slut) })) : kFraPlan(fra, til); } catch { r = kFraPlan(fra, til); }
  const blob = new Blob([kIcs(r.filter(kSynlig))], { type: "text/calendar" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "svoemmekoersel.ics"; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  K.besked = "Filen er hentet. Åbn den for at lægge aktiviteterne i din kalender. Den opdaterer sig ikke selv, så brug abonnementet, hvis du vil have ændringer med."; tegn();
}
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b || !b.dataset.a.startsWith("kal-")) return;
  const a = b.dataset.a;
  if (a === "kal-vis-som") { K.vis = b.dataset.v; K.dag = null; }
  if (a === "kal-flyt") { const n = +b.dataset.n; K.dato = K.vis === "uge" ? plusDage(K.dato, 7 * n) : new Date(K.dato.getFullYear(), K.dato.getMonth() + n, 1); K.dag = null; }
  if (a === "kal-idag") { K.dato = new Date(); K.dag = K.vis === "maaned" ? ymd(new Date()) : null; }
  if (a === "kal-dag") K.dag = b.dataset.d === K.dag ? null : b.dataset.d;
  if (a === "kal-type") { const k = b.dataset.k; K.typer.has(k) ? K.typer.delete(k) : K.typer.add(k); gemKFilter(); }
  if (a === "kal-mine") { K.mine = !K.mine; gemKFilter(); }
  if (a === "kal-vis") { S.aaben.add(+b.dataset.aid); location.hash = "#plan"; return; }
  if (a === "kal-kopier") { try { await navigator.clipboard.writeText(kFeed()); K.besked = "Linket er kopieret. Sæt det ind under Tilføj kalender fra URL."; } catch { K.besked = "Kunne ikke kopiere."; } }
  if (a === "kal-fil") return kHentFil();
  if (a === "kal-nyt-link") { if (!confirm("Det gamle link holder op med at virke. Vil du lave et nyt?")) return; try { K.token = await api.rpc("nyt_kalender_token", {}); K.besked = "Der er lavet et nyt link. Tilføj kalenderen igen med det nye link."; } catch (x) { K.besked = x.message; } }
  tegn();
});

let ventende;
async function start() {
  try {
    S.email = await api.email();
    if (!S.email) return loginSide();
    await hent();
    if (!S.mig) return loginSide(`${esc(S.email)} er ikke tilføjet endnu. Bed en admin om at tilføje dig under Forældre.`);
    header(); tegn(); pushStatus(); tjekVersion();
    S.aaben.forEach(aabnTraad);
    if (!start.lytter) {
      start.lytter = true;
      api.lyt(() => { clearTimeout(ventende); ventende = setTimeout(async () => {
        if (document.activeElement?.matches("textarea, input")) return; // forstyr ikke mens man skriver
        await hent(); header(); tegn(); S.aaben.forEach(aabnTraad);
      }, 400); });
    }
  } catch (e) {
    $("#app").innerHTML = `<div class="state error"><h2>Appen kunne ikke hente data</h2><p>${esc(e.message)}</p></div>`;
  }
}
start();
}

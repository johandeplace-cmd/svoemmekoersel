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
      return { familier: f, medlemmer: m, aktiviteter: a, ture: t, deltagelse: d, beskeder: b };
    },
    async beskeder(aid) { return ok(await sb.from("beskeder").select("*").eq("aktivitet_id", aid).order("oprettet")); },
    async skriv(aid, tekst, mig) { ok(await sb.from("beskeder").insert({ aktivitet_id: aid, email: mig.email, navn: mig.navn, tekst })); },
    async rpc(fn, args) { return ok(await sb.rpc(fn, args)); },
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
  S.synk = d.aktiviteter.reduce((m, x) => x.opdateret > m ? x.opdateret : m, "");
}

const famNavn = id => S.fam[id]?.barn ?? "?";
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
    `<li${b.email === S.email ? ' class="own"' : b.email === "system" ? ' class="system"' : ""}><p class="msg-meta"><b>${esc(b.navn)}</b> ${tidSiden(new Date(b.oprettet))}</p><p>${esc(b.tekst)}</p></li>`).join("")}</ol>`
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
function medlemStatus(m) {
  const st = (S.status || []).find(x => x.email === m.email) || {};
  const sendt = [st.inviteret, st.mail_sendt].filter(Boolean).sort().at(-1);
  if (st.sidst_inde) return { k: "ok", t: "Har adgang", d: `Sidst logget ind ${tid(st.sidst_inde)}` };
  if (sendt) return { k: "sendt", t: "Invitation sendt", d: `${tid(sendt)}. Har ikke logget ind endnu` };
  return { k: "ingen", t: "Ikke inviteret", d: "Har ikke fået en login-mail" };
}

function foraeldre() {
  if (!S.mig?.admin) return `<div class="state"><h2>Kun for admin</h2></div>`;
  if (S.status === null) { hentStatus(); }
  const rk = S.medlemmer.slice().sort((a, b) => a.familie_id - b.familie_id || a.navn.localeCompare(b.navn, "da"));
  const n = { ok: 0, sendt: 0, ingen: 0 }; rk.forEach(m => n[medlemStatus(m).k]++);
  return `<section class="admin"><h2>Forældre med adgang</h2>
    <p class="summary">${n.ok} har adgang, ${n.sendt} er inviteret men ikke logget ind, ${n.ingen} er ikke inviteret.</p>
    ${S.besked ? `<p class="state" role="status">${esc(S.besked)}</p>` : ""}
    ${(S.anmod || []).length ? `<section class="requests" aria-labelledby="anmod-h"><h3 id="anmod-h">Har bedt om adgang</h3>
      <p class="muted">Har prøvet at logge ind, men er ikke tilføjet. Vælg barn og giv adgang.</p>
      <ul class="members">${S.anmod.map((a, i) => `<li class="member" data-s="anmod"><div class="member-who"><b>${esc(a.email)}</b><span class="muted">Seneste forsøg ${tid(a.seneste)}</span></div>
        <form class="grantform" data-e="${esc(a.email)}"><label>Navn<input type="text" name="navn" id="an-navn-${i}" required autocomplete="off"></label>
          <label>Barn<select name="familie" id="an-fam-${i}">${S.familier.map(f => `<option value="${f.id}">${esc(f.barn)}</option>`).join("")}</select></label>
          <button type="submit" class="btn btn--primary">Giv adgang</button></form></li>`).join("")}</ul></section>` : ""}
    <ul class="members">${rk.map(m => { const st = medlemStatus(m), mig = m.email === S.email;
      return `<li class="member" data-s="${st.k}">
        <div class="member-who"><span><b>${esc(m.navn)}</b>${m.admin ? " (admin)" : ""}</span><span class="muted">${esc(famNavn(m.familie_id))}, ${esc(m.email)}</span></div>
        <div class="member-state"><span class="pill" data-s="${st.k}">${st.t}</span><small>${esc(st.d)}</small></div>
        <div class="member-act">${mig ? "" : `<button type="button" class="btn ${st.k === "ingen" ? "btn--primary" : "btn--secondary"}" data-a="inviter" data-e="${esc(m.email)}">${st.k === "ingen" ? "Send invitation" : "Send igen"}</button>
          <button type="button" class="btn btn--secondary" data-a="fjern" data-e="${esc(m.email)}">Fjern</button>`}</div></li>`; }).join("")}</ul>
    <form class="memberform" id="nyt-medlem"><h3>Tilføj forælder</h3>
      <label>Navn<input type="text" name="navn" id="nm-navn" required autocomplete="off"></label>
      <label>Mail<input name="email" id="nm-mail" type="email" inputmode="email" required autocomplete="off"></label>
      <label>Barn<select name="familie" id="nm-fam">${S.familier.map(f => `<option value="${f.id}">${esc(f.barn)} (${esc(f.foraeldre)})</option>`).join("")}</select></label>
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
  const v = (location.hash.slice(1) || "plan");
  document.querySelectorAll("#views a").forEach(a => a.setAttribute("aria-current", a.dataset.v === v ? "page" : "false"));
  const nu = Date.now(), kommende = S.akt.filter(a => a.e.getTime() >= nu);
  const ledige = kommende.filter(a => !a.aflyst && !ingenMed(a.id) && !minFrameldt(a.id) && (S.ture[a.id] || []).some(ledig));
  const ledigeVis = kommende.filter(a => S.aaben.has(a.id) || (!a.aflyst && !ingenMed(a.id) && !minFrameldt(a.id) && (S.ture[a.id] || []).some(ledig)));
  $("#ledige-antal").textContent = ledige.length ? `(${ledige.length})` : "";
  $("#admin-link").hidden = !S.mig?.admin;
  let html = S.fejl ? `<div class="state error" role="alert"><p>${esc(S.fejl)}</p></div>` : "";
  if (v === "foraeldre") html += foraeldre();
  else if (v === "ledige") html += `<p class="intro">Ture uden chauffør. Den første, der trykker Tag turen, får den. Aftal gerne i tråden først.</p>` +
    liste(ledigeVis, ["Ingen ledige ture", "Alle ture har en chauffør lige nu."]);
  else if (v === "mine") html += liste(kommende.filter(a => S.aaben.has(a.id) || (S.ture[a.id] || []).some(erMin)), ["Ingen ture", "Din familie har ingen ture i den kommende periode."]);
  else {
    const n = kommende.find(a => !a.aflyst && (S.ture[a.id] || []).some(erMin)) || kommende.find(a => !a.aflyst);
    html += (n ? plakat(n) : "") + liste(kommende, ["Ingen aktiviteter", "Der er ingen aktiviteter fra Holdsport i den kommende periode. Listen opdateres hvert kvarter."]);
  }
  $("#app").innerHTML = html;
  $("#app").setAttribute("aria-busy", "false");
}

function header() {
  $("#mig").innerHTML = S.mig ? `<span>${esc(S.mig.navn)}, ${esc(famNavn(S.mig.familie_id))}s familie</span>${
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
      <button type="submit" class="btn btn--primary">Send login-link</button></form></section>`;
}

// ── Handlinger ────────────────────────────────────────────────────────
async function gør(fn, args, ok) {
  try { S.fejl = ""; await api.rpc(fn, args); if (ok) ok(); await hent(); }
  catch (e) { S.fejl = e.message || "Noget gik galt"; await hent().catch(() => {}); }
  tegn();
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
    case "note": S.noteForm.has(tid) ? S.noteForm.delete(tid) : S.noteForm.add(tid); tegn(); break;
    case "fjern": S.status = null; return gør("fjern_medlem", { p_email: b.dataset.e });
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
    try { await api.login(mail); loginSide(`Tjek din mail (${esc(mail)}) og tryk på linket. Du kan lukke denne side.`); }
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
    await gør("gem_medlem", { p_email: mail, p_familie: Number(f.familie.value), p_navn: f.navn.value, p_admin: false });
    if (!S.fejl) await inviter(mail);
  } else if (f.id === "nyt-medlem") {
    const mail = f.email.value.trim().toLowerCase(), send = f.inviter.checked;
    S.besked = "";
    await gør("gem_medlem", { p_email: mail, p_familie: Number(f.familie.value), p_navn: f.navn.value, p_admin: f.admin.checked });
    if (!S.fejl) { if (send) await inviter(mail); else { S.besked = `${mail} er tilføjet.`; await hentStatus(); } }
  }
});

window.addEventListener("hashchange", () => { if (!S.mig) return; if (location.hash === "#foraeldre") { S.status = null; S.besked = ""; } tegn(); });

let ventende;
async function start() {
  try {
    S.email = await api.email();
    if (!S.email) return loginSide();
    await hent();
    if (!S.mig) return loginSide(`${esc(S.email)} er ikke tilføjet endnu. Bed en admin om at tilføje dig under Forældre.`);
    header(); tegn();
    S.aaben.forEach(aabnTraad);
    if (!start.lytter) {
      start.lytter = true;
      api.lyt(() => { clearTimeout(ventende); ventende = setTimeout(async () => {
        if (document.activeElement?.matches("textarea, input")) return; // forstyr ikke mens man skriver
        await hent(); tegn(); S.aaben.forEach(aabnTraad);
      }, 400); });
    }
  } catch (e) {
    $("#app").innerHTML = `<div class="state error"><h2>Appen kunne ikke hente data</h2><p>${esc(e.message)}</p></div>`;
  }
}
start();
}

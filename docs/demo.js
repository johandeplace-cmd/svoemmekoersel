/* Demo uden database: samme funktioner som Supabase, men alt ligger i hukommelsen.
   Bruges når config.js er tom. Reglerne svarer til supabase/schema.sql. */
window.SVK_DEMO_API = () => {
  const D = window.SVK_DEMO_DATA || lavDemo();
  let mig = D.medlemmer[0].email, næste = 1000;
  const min = () => D.medlemmer.find(m => m.email === mig);
  const ture = () => D.ture;
  const fejl = m => { throw new Error(m); };
  const nul = t => Object.assign(t, { hentes_kl: null, klar_kl: null, note: "" });
  const rpc = {
    tag_tur({ p_tur }) { const t = ture().find(x => x.id === p_tur); if (t && skal(t.aktivitet_id, min().familie_id) === "ikke_med") fejl("Jeres barn er meldt fra den dag, så I kan ikke tage turen"); if (!t || t.status === "tildelt") fejl("Turen er allerede taget"); nul(Object.assign(t, { familie_id: min().familie_id, status: "tildelt", udbudt_af: null })); },
    udbyd_tur({ p_tur }) { const t = ture().find(x => x.id === p_tur); if (!t || t.status !== "tildelt" || (t.familie_id !== min().familie_id && !min().admin)) fejl("Du kan kun udbyde din egen tur"); nul(Object.assign(t, { udbudt_af: t.familie_id, familie_id: null, status: "udbudt" })); },
    tildel_tur({ p_tur, p_familie }) { const t = ture().find(x => x.id === p_tur); if (t && skal(t.aktivitet_id, p_familie) === "ikke_med") fejl("Barnet er meldt fra den dag, så familien kan ikke få turen"); if (!t || !(min().admin || t.status !== "tildelt" || t.familie_id === min().familie_id)) fejl("Du kan ikke ændre den tur"); nul(Object.assign(t, { familie_id: p_familie, status: "tildelt", udbudt_af: null })); },
    del_tur({ p_aktivitet, p_udbyd }) {
      const b = ture().find(x => x.aktivitet_id === p_aktivitet && x.retning === "begge"); if (!b) fejl("Turen er allerede delt");
      if (!(min().admin || b.familie_id === min().familie_id || b.status !== "tildelt")) fejl("Du kan ikke dele den tur");
      D.ture = ture().filter(x => x !== b);
      const u = { ...b, id: næste++, retning: "ud" }, h = nul({ ...b, id: næste++, retning: "hjem" });
      D.ture.push(u, h);
      const x = p_udbyd === "ud" ? u : p_udbyd === "hjem" ? h : null;
      if (x && b.status === "tildelt") nul(Object.assign(x, { udbudt_af: x.familie_id, familie_id: null, status: "udbudt" }));
    },
    saml_tur({ p_aktivitet }) {
      const u = ture().find(x => x.aktivitet_id === p_aktivitet && x.retning === "ud"), h = ture().find(x => x.aktivitet_id === p_aktivitet && x.retning === "hjem");
      if (!u || !h || u.status !== h.status || u.familie_id !== h.familie_id) fejl("Ud og hjem skal have samme status for at blive samlet");
      D.ture = ture().filter(x => x !== u && x !== h); D.ture.push({ ...u, id: næste++, retning: "begge" });
    },
    saet_note({ p_tur, p_hentes, p_klar, p_note }) { const t = ture().find(x => x.id === p_tur); if (!t || t.status !== "tildelt" || (t.familie_id !== min().familie_id && !min().admin)) fejl("Kun den der kører, kan skrive noten"); Object.assign(t, { hentes_kl: p_hentes, klar_kl: p_klar, note: (p_note || "").slice(0, 500) }); },
    saet_koersel({ p_aktivitet, p_valg }) {
      const f = min().familie_id;
      let d = D.deltagelse.find(x => x.aktivitet_id === p_aktivitet && x.familie_id === f); if (!d) D.deltagelse.push(d = { aktivitet_id: p_aktivitet, familie_id: f, holdsport_status: null }); d.koersel = p_valg;
      const st = skal(p_aktivitet, f), barn = D.familier.find(x => x.id === f).barn;
      for (const t of ture().filter(x => x.aktivitet_id === p_aktivitet)) {
        if (st === "ikke_med" && t.familie_id === f && t.status === "tildelt") { nul(Object.assign(t, { status: "udbudt", udbudt_af: f, familie_id: null, auto_udbudt: true })); system(p_aktivitet, `${barn} er meldt fra, så turen er udbudt. Den første der trykker Tag turen, får den.`); }
        if (st === "med" && t.udbudt_af === f && t.status === "udbudt" && t.auto_udbudt) { Object.assign(t, { status: "tildelt", familie_id: f, udbudt_af: null, auto_udbudt: false }); system(p_aktivitet, `${barn} er meldt til igen, så turen går tilbage til ${barn}s familie.`); }
      }
    },
    gem_medlem({ p_email, p_familie, p_navn, p_admin }) { if (!min().admin) fejl("Kun admin"); const e = p_email.trim().toLowerCase(); D.medlemmer = D.medlemmer.filter(m => m.email !== e); D.medlemmer.push({ email: e, familie_id: p_familie, navn: p_navn.trim(), admin: !!p_admin }); },
    fjern_medlem({ p_email }) { if (!min().admin) fejl("Kun admin"); D.medlemmer = D.medlemmer.filter(m => m.email !== p_email); },
  };
  const kopi = x => JSON.parse(JSON.stringify(x));
  function skal(a, f) { const d = D.deltagelse.find(x => x.aktivitet_id === a && x.familie_id === f); return d?.koersel || (d?.holdsport_status === 1 ? "med" : d?.holdsport_status === 2 ? "ikke_med" : null); }
  function system(a, tekst) { D.beskeder.push({ id: næste++, aktivitet_id: a, email: "system", navn: "Svømmekørsel", tekst, oprettet: new Date().toISOString() }); }
  return {
    demo: true,
    async email() { return mig; },
    async login() {}, async logout() {},
    async inviter(email) { const m = D.medlemmer.find(x => x.email === email); if (m) m.inviteret = new Date().toISOString(); },
    async medlemStatus() { return kopi({ status: D.medlemmer.map(m => ({ email: m.email, inviteret: m.inviteret || null, mail_sendt: null, sidst_inde: m.sidst_inde || null })), anmodninger: [] }); },
    async hent() { return kopi({ st: D.st || { staevner: [], sv: [], loeb: [], tjek: [] }, familier: D.familier, medlemmer: D.medlemmer, aktiviteter: D.aktiviteter, ture: D.ture, deltagelse: D.deltagelse, beskeder: D.beskeder.map(b => ({ aktivitet_id: b.aktivitet_id })) }); },
    async beskeder(aid) { return kopi(D.beskeder.filter(b => b.aktivitet_id === aid)); },
    async skriv(aid, tekst, m) { D.beskeder.push({ id: næste++, aktivitet_id: aid, email: m.email, navn: m.navn, tekst, oprettet: new Date().toISOString() }); },
    async rpc(fn, args) { rpc[fn](args); },
    lyt() {},
    skift(e) { mig = e; },
    skiftHtml(e) {
      return `<label class="switch">Se som <select data-a="skift">${D.medlemmer.map(m =>
        `<option value="${m.email}"${m.email === e ? " selected" : ""}>${m.navn}</option>`).join("")}</select></label>`;
    },
  };

  function lavDemo() {
    const familier = [
      { id: 1, barn: "Barn 1", foraeldre: "Forældre 1", fast_dag: 0 },
      { id: 2, barn: "Barn 2", foraeldre: "Forældre 2", fast_dag: 2 },
      { id: 3, barn: "Barn 3", foraeldre: "Forældre 3", fast_dag: 4 },
      { id: 4, barn: "Barn 4", foraeldre: "Forældre 4", fast_dag: null },
    ];
    const medlemmer = familier.map(f => ({ email: `forælder${f.id}@eksempel.dk`, familie_id: f.id, navn: `Forælder ${f.id}`, admin: f.id === 1, sidst_inde: f.id <= 2 ? new Date(Date.now() - f.id * 36e5).toISOString() : null }));
    const plan = { 1: ["Mandagstræning", 16, 30, 120], 2: ["Tirsdagstræning", 18, 0, 60], 3: ["Onsdagstræning", 18, 0, 90], 5: ["Fredagstræning", 17, 15, 75], 0: ["Søndagstræning", 14, 0, 120] };
    const aktiviteter = [], tur = [], deltagelse = [];
    const d = new Date(); d.setHours(0, 0, 0, 0);
    let id = 1, tid = 1;
    for (let i = 0; i < 28; i++, d.setDate(d.getDate() + 1)) {
      const p = plan[d.getDay()]; if (!p) continue;
      const s = new Date(d); s.setHours(p[1], p[2]); const e = new Date(s.getTime() + p[3] * 6e4);
      const fast = d.getDay() !== 2, wd = (d.getDay() + 6) % 7;
      aktiviteter.push({ id, navn: p[0], start: s.toISOString(), slut: e.toISOString(), sted: d.getDay() % 2 ? "Svømmehal Nord" : "Svømmehal Syd", kommentar: "", fast, aflyst: false });
      const f = fast ? familier.find(x => x.fast_dag === wd) : null;
      tur.push({ id: tid++, aktivitet_id: id, retning: "begge", familie_id: f?.id ?? null, status: f ? "tildelt" : "aaben", udbudt_af: null, hentes_kl: null, klar_kl: null, note: "" });
      for (const fa of familier) deltagelse.push({ aktivitet_id: id, familie_id: fa.id, holdsport_status: [1, 1, 1, 2, null][(id + fa.id) % 5], koersel: null });
      id++;
    }
    return { familier, medlemmer, aktiviteter, ture: tur, deltagelse, beskeder: [] };
  }
};

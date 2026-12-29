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
    tjek_punkt({ p_loeb, p_punkt, p_til }) {
      if (!hl()) fejl("Kun holdledere kan krydse af");
      D.st.tjek = D.st.tjek.filter(x => !(x.loeb_id === p_loeb && x.punkt === p_punkt));
      if (p_til) D.st.tjek.push({ loeb_id: p_loeb, punkt: p_punkt, af: min().navn, tid: new Date().toISOString() });
    },
    saet_forsinkelse({ p_staevne, p_min }) { if (!hl()) fejl("Kun holdledere"); D.st.staevner.find(x => x.id === p_staevne).forsinkelse_min = Math.max(-60, Math.min(180, p_min)); },
    gem_loeb({ p_staevne, p_loeb }) {
      if (t === "sponsor_posteringer" ? !D.medlemmer.find(m => m.email === mig)?.admin : !hl()) fejl(t === "sponsor_posteringer" ? "Kun admin" : "Kun holdledere");
      for (const x of p_loeb) {
        const nr = x.loeb_nr === "" ? null : +x.loeb_nr;
        let l = D.st.loeb.find(y => y.svoemmer_id === +x.svoemmer_id && y.loeb_nr === nr);
        if (!l) D.st.loeb.push(l = { id: næste++, staevne_id: p_staevne, svoemmer_id: +x.svoemmer_id, loeb_nr: nr });
        Object.assign(l, { disciplin: x.disciplin || "", heat: x.heat === "" || x.heat == null ? null : +x.heat, bane: x.bane === "" || x.bane == null ? null : +x.bane, starttid: x.starttid || null, tilmeldt_tid: x.tilmeldt_tid || "" });
      }
    },
    slet_loeb({ p_loeb }) { if (!hl()) fejl("Kun holdledere"); D.st.loeb = D.st.loeb.filter(l => l.id !== p_loeb); D.st.tjek = D.st.tjek.filter(t => t.loeb_id !== p_loeb); },
    tilfoej_svoemmer({ p_staevne, p_navn }) { if (!hl()) fejl("Kun holdledere"); D.st.sv.push({ id: næste++, staevne_id: p_staevne, navn: p_navn.trim(), status: 1 }); },
    saet_holdleder({ p_email, p_til }) { if (!min().admin) fejl("Kun admin"); D.medlemmer.find(m => m.email === p_email).holdleder = p_til; },
    gem_program({ p_staevne, p_program }) { if (!hl()) fejl("Kun holdledere"); const st = D.st.staevner.find(x => x.id === p_staevne); st.program = p_program; D.st.loeb.filter(l => l.staevne_id === p_staevne && !l.disciplin).forEach(l => { l.disciplin = p_program.find(p => p.nr === l.loeb_nr)?.disciplin || ""; }); },
    gem_medlem({ p_email, p_familie, p_navn, p_admin }) { if (!min().admin) fejl("Kun admin"); const e = p_email.trim().toLowerCase(); D.medlemmer = D.medlemmer.filter(m => m.email !== e); D.medlemmer.push({ email: e, familie_id: p_familie, navn: p_navn.trim(), admin: !!p_admin }); },
    fjern_medlem({ p_email }) { if (!min().admin) fejl("Kun admin"); D.medlemmer = D.medlemmer.filter(m => m.email !== p_email); },
  };
  const kopi = x => JSON.parse(JSON.stringify(x));
  const hl = () => min().admin || min().holdleder;
  if (!D.st) D.st = demoStaevne();
  if (!D.cp) D.cp = demoCamp();
  function campVisning() {
    const c = D.cp.camps.at(-1); if (!c) return { camp: null, boern: [], program: [], taelling: [], tjek: [], pakke: [], pakket: [] };
    const af = t => D.cp[t].filter(x => x.camp_id === c.id);
    const taelling = af("camp_taelling").sort((a, b) => b.oprettet.localeCompare(a.oprettet)), pakke = af("camp_pakkeliste");
    return { camp: c, boern: af("camp_boern").sort((a, b) => a.navn.localeCompare(b.navn, "da")), program: af("camp_program").sort((a, b) => a.start.localeCompare(b.start)),
      taelling, tjek: D.cp.camp_tjek.filter(x => taelling.some(t => t.id === x.taelling_id)), pakke, pakket: D.cp.camp_pakket.filter(x => pakke.some(p => p.id === x.punkt_id)) };
  }
  function demoCamp() {
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    const t = (dag, h, m = 0) => { const d = new Date(d0); d.setDate(d.getDate() + dag); d.setHours(h, m); return d.toISOString(); };
    const navne = D.familier.map(f => f.barn).concat(["Oskar", "Freja", "Emil", "Ida", "Noah", "Alma"]);
    const info = { 1: ["Henrik", "40 12 34 56", "Nødder", "", ""], 3: ["Maja", "22 33 44 55", "", "Astmaspray morgen og aften", ""], 6: ["", "", "", "", "Bliver nemt kold, ekstra trøje"] };
    const boern = navne.map((n, i) => ({ id: 8000 + i, camp_id: 1, navn: n, status: n === "Freja" ? 2 : 1, foraelder_navn: info[i]?.[0] || "", foraelder_tlf: info[i]?.[1] || "",
      allergier: info[i]?.[2] || "", medicin: info[i]?.[3] || "", hensyn: info[i]?.[4] || "", vaerelse: i < 4 ? "1" : i < 7 ? "2" : "" }));
    const prog = [[0, 7, 30, 8, 0, "Morgenmad", "Kantinen"], [0, 8, 30, 10, 0, "Træning 1", "Svømmehallen"], [0, 12, 0, 12, 45, "Frokost", "Kantinen"],
      [0, 14, 0, 16, 0, "Træning 2", "Svømmehallen"], [0, 18, 0, 19, 0, "Aftensmad", "Kantinen"], [0, 21, 0, null, null, "Sengetid", ""],
      [1, 7, 30, 8, 0, "Morgenmad", "Kantinen"], [1, 9, 0, 11, 0, "Træning 3", "Svømmehallen"], [1, 13, 0, null, null, "Hjemrejse", "Bussen ved hallen"]];
    return { camps: [{ id: 1, navn: "VG5 vintercamp (prototype)", start: t(0, 8), slut: t(1, 14), sted: "Svømmecenter Korsør", info: "Afgang fra Rødovre Station kl. 7.00." }],
      camp_boern: boern, camp_program: prog.map(([d, h, m, h2, m2, titel, sted], i) => ({ id: 8100 + i, camp_id: 1, start: t(d, h, m), slut: h2 == null ? null : t(d, h2, m2), titel, sted, note: "" })),
      camp_taelling: [{ id: 8200, camp_id: 1, navn: "Afgang", oprettet: new Date(Date.now() - 36e5).toISOString(), af: "Sofie" }],
      camp_tjek: boern.filter(b => b.status === 1 && b.id % 3 !== 0).map(b => ({ taelling_id: 8200, barn_id: b.id, af: "Sofie", tid: new Date().toISOString() })),
      camp_pakkeliste: [], camp_pakket: [] };
  }
  function demoStaevne() {
    const nu = Date.now(), om = m => new Date(nu + m * 6e4).toISOString();
    const navne = D.familier.map(f => f.barn).concat(["Oskar", "Freja", "Emil", "Ida"]);
    const sv = navne.map((n, i) => ({ id: 9000 + i, staevne_id: 1, navn: n, status: n === "Freja" ? 2 : 1 }));
    const plan = [[0, 3, "50 fri, drenge gruppe C", 1, 2, 12, "45,32"], [1, 4, "50 fri, piger gruppe C", 1, 1, 22, "47,80"],
      [2, 4, "50 fri, piger gruppe C", 2, 5, 35, "46,02"], [6, 5, "100 medley, drenge gruppe B", 2, 3, 48, "1.38,40"],
      [3, 10, "100 bryst, piger gruppe C", 1, 6, 70, "1.49,00"], [0, 9, "100 bryst, drenge gruppe C", 1, 3, 95, "1.52,10"],
      [7, 13, "100 fri, piger gruppe B", 3, 4, 120, "1.21,50"], [4, 1, "100 ryg, drenge gruppe B", 2, 2, -40, "1.35,20"]];
    const loeb = plan.map(([i, nr, disc, heat, bane, m, tid], k) => ({ id: 9500 + k, staevne_id: 1, svoemmer_id: 9000 + i, loeb_nr: nr, disciplin: disc, heat, bane, starttid: om(m), tilmeldt_tid: tid }));
    const tjek = [{ loeb_id: 9500, punkt: "mad", af: "Sofie", tid: om(-50) }, { loeb_id: 9500, punkt: "opvarmning", af: "Sofie", tid: om(-35) }];
    return { staevner: [{ id: 1, navn: "VG17 Adventsstævne (prototype)", start: om(-180), slut: om(300), sted: "Glostrup svømmehal, Christiansvej 2", info: "Mødes kl. 08:00 omklædt på kanten. Stævnestart kl. 10:00.", forsinkelse_min: 0 }], sv, loeb, tjek };
  }
  function skal(a, f) { const d = D.deltagelse.find(x => x.aktivitet_id === a && x.familie_id === f); return d?.koersel || (d?.holdsport_status === 1 ? "med" : d?.holdsport_status === 2 ? "ikke_med" : null); }
  function system(a, tekst) { D.beskeder.push({ id: næste++, aktivitet_id: a, email: "system", navn: "Svømmekørsel", tekst, oprettet: new Date().toISOString() }); }
  return {
    demo: true,
    async email() { return mig; },
    async login() {}, async logout() {},
    async inviter(email) { const m = D.medlemmer.find(x => x.email === email); if (m) m.inviteret = new Date().toISOString(); },
    async medlemStatus() { return kopi({ status: D.medlemmer.map(m => ({ email: m.email, inviteret: m.inviteret || null, mail_sendt: null, sidst_inde: m.sidst_inde || null })), anmodninger: [] }); },
    async hent() { return kopi({ sponsor: (D.cp.sponsor_posteringer || []).filter(p => D.medlemmer.find(m => m.email === mig)?.admin || p.familie_id === D.medlemmer.find(m => m.email === mig)?.familie_id), notif: [], camp: campVisning(), st: D.st || { staevner: [], sv: [], loeb: [], tjek: [] }, familier: D.familier, medlemmer: D.medlemmer, aktiviteter: D.aktiviteter, ture: D.ture, deltagelse: D.deltagelse, beskeder: D.beskeder.map(b => ({ aktivitet_id: b.aktivitet_id })) }); },
    async beskeder(aid) { return kopi(D.beskeder.filter(b => b.aktivitet_id === aid)); },
    async skriv(aid, tekst, m) { D.beskeder.push({ id: næste++, aktivitet_id: aid, email: m.email, navn: m.navn, tekst, oprettet: new Date().toISOString() }); },
    async rpc(fn, args) { rpc[fn](args); },
    async tabel(op, t, data, match) {
      if (t === "sponsor_posteringer" ? !D.medlemmer.find(m => m.email === mig)?.admin : !hl()) fejl(t === "sponsor_posteringer" ? "Kun admin" : "Kun holdledere");
      const T = D.cp[t] ||= [], hit = r => Object.entries(match || {}).every(([k, v]) => r[k] === v);
      if (op === "insert") for (const r of [].concat(data)) T.push({ id: næste++, oprettet: new Date().toISOString(), tid: new Date().toISOString(), ...r });
      else if (op === "update") T.filter(hit).forEach(r => Object.assign(r, data));
      else D.cp[t] = T.filter(r => !hit(r));
      if (t === "camp_boern" && op === "delete") D.cp.camp_tjek = D.cp.camp_tjek.filter(x => x.barn_id !== match.id);
    },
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

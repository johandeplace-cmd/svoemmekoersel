// Sponsorbevis i samme opsætning som klubbens diplom. Læses via sponsor_bevis med sponsorens eget link.
(async () => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = s => document.querySelector(s);
  const fejl = t => { $("#bevis").innerHTML = `<div class="msg"><h1>${t}</h1><p>Spørg familien, der sendte linket, om et nyt.</p></div>`; };
  const token = new URLSearchParams(location.search).get("b") || "";
  const C = window.SVK || {};
  if (!token || !C.supabaseUrl) return fejl("Beviset findes ikke");
  let d;
  try {
    const sb = supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const r = await sb.rpc("sponsor_bevis", { p_token: token });
    if (r.error) throw r.error;
    d = r.data;
  } catch { return fejl("Beviset kunne ikke hentes lige nu"); }
  if (!d) return fejl("Linket virker ikke længere");

  document.title = `Sponsorbevis ${d.aar} · ${d.navn}`;
  const n = d.sponsor.length, kl = n > 26 ? " meget-lang" : n > 14 ? " lang" : "";
  const info = [d.alder != null && `${d.alder} år`, d.klub].filter(Boolean).join(" · ");
  const første = d.aar_som_stoette <= 1;
  const fra = Math.min(d.siden_aar || d.aar, d.aar);
  const aarene = Array.from({ length: d.aar - fra + 1 }, (_, i) => fra + i);
  $("#bevis").innerHTML = `<article class="cert">
    <img class="splash-v" src="bevis-grafik/splash-venstre.webp" alt="">
    <img class="splash-h" src="bevis-grafik/splash-hoejre.webp" alt="">
    ${d.billede ? `<img class="foto" src="${esc(d.billede)}" alt="${esc(d.navn)}">` : ""}
    <div class="tekst">
      <div>
        <h1 class="titel">Sponsorbevis ${d.aar}</h1>
        <p class="sponsor${kl}">${esc(d.sponsor)}</p>
        <p class="stoetter">støtter <b>${esc(d.navn)}</b></p>
        ${info ? `<p class="info">${esc(info)}</p>` : ""}
        ${d.disciplin ? `<p class="info">Yndlingsdisciplin: ${esc(d.disciplin)}</p>` : ""}
        ${d.tekst ? `<p class="om">${esc(d.tekst)}</p>` : ""}
      </div>
      <p class="tal">${første ? `<span class="stor">1.</span><span class="enhed">år som sponsor</span>` : `<span class="stor">${d.aar_som_stoette}</span><span class="enhed">år som fast støtte</span>`}
        <span class="aarliste">${aarene.length > 6 ? `${aarene[0]} – ${aarene.at(-1)}` : aarene.join(" · ")}</span></p>
    </div>
    ${d.logo ? `<img class="splogo${/hvid|white|negativ/i.test(d.logo) ? " lys" : ""}" src="${esc(d.logo)}" alt="${esc(d.sponsor)}" referrerpolicy="no-referrer">` : ""}
    <p class="tak">Tak for din støtte!</p>
    <div class="frame"></div>
  </article>`;
  $("#print").hidden = false;
  $("#print").addEventListener("click", () => window.print());
  $("#hint").textContent = "Tip: slå baggrundsgrafik til i udskriftsvinduet. Du kan også gemme som PDF.";
})();

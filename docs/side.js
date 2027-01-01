// Den delte sponsorside. Læser kun via funktionen sponsor_side med linkets kode.
(async () => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dag = d => new Date(String(d).length === 10 ? d + "T12:00" : d).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" });
  const kl = d => new Date(d).toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" });
  const $ = s => document.querySelector(s);
  const vis = (titel, html) => { $("#titel").textContent = titel; $("#side").innerHTML = html; document.title = titel; };
  const token = new URLSearchParams(location.search).get("l") || "";
  const C = window.SVK || {};
  if (!token || !C.supabaseUrl) return vis("Siden findes ikke", `<p class="lead">Linket virker ikke. Spørg den, der sendte det, om et nyt.</p>`);
  let d;
  try {
    const sb = supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const r = await sb.rpc("sponsor_side", { p_token: token });
    if (r.error) throw r.error;
    d = r.data;
  } catch (e) { return vis("Noget gik galt", `<p class="lead">Siden kunne ikke hentes lige nu. Prøv igen om lidt.</p>`); }
  if (!d) return vis("Siden er ikke delt", `<p class="lead">Siden er ikke delt lige nu, eller linket er skiftet ud. Spørg den, der sendte det, om et nyt.</p>`);

  const titel = d.overskrift || `${d.barn} svømmer`;
  let h = d.intro ? `<p class="lead pubintro">${esc(d.intro).replace(/\n/g, "<br>")}</p>` : "";
  if (d.maal.length) h += `<section class="pubsec"><h2>Mål</h2><ul class="pubmaal">${d.maal.map(m => `<li class="${m.naaet ? "naaet" : ""}"><span class="mk" aria-hidden="true">${m.naaet ? "✓" : ""}</span><span>${esc(m.tekst)}${m.naaet ? ` <b class="vh">nået</b>` : ""}</span></li>`).join("")}</ul></section>`;
  if (d.kommende.length) h += `<section class="pubsec"><h2>Kommende stævner</h2><ul class="publist">${d.kommende.map(k => `<li><b>${esc(k.navn)}</b><span class="muted">${dag(k.start)} kl. ${kl(k.start)}${k.sted ? ` · ${esc(k.sted)}` : ""}</span></li>`).join("")}</ul></section>`;
  if (d.resultater.length) h += `<section class="pubsec"><h2>Resultater</h2><ul class="publist">${d.resultater.map(r => `<li><b>${esc(r.disciplin)}${r.tid ? ` · ${esc(r.tid)}` : ""}${r.placering ? ` · nr. ${esc(r.placering)}` : ""}</b><span class="muted">${esc(r.staevne)} · ${dag(r.dato)}${r.note ? ` · ${esc(r.note)}` : ""}</span></li>`).join("")}</ul></section>`;
  if (d.opslag.length) h += `<section class="pubsec"><h2>Seneste nyt</h2><ul class="pubposts">${d.opslag.map(o => `<li>${o.billede ? `<img src="${esc(o.billede)}" alt="" loading="lazy">` : ""}${o.tekst ? `<p>${esc(o.tekst).replace(/\n/g, "<br>")}</p>` : ""}<p class="muted">${dag(o.dato)}</p></li>`).join("")}</ul></section>`;
  if (!h) h = `<p class="lead">Her kommer snart mål, resultater og nyt fra ${esc(d.barn)}.</p>`;
  vis(titel, h);
})();

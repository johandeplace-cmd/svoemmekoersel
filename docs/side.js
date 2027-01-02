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
  let d, klient;
  const sb2 = () => klient;
  try {
    const sb = klient = supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const r = await sb.rpc("sponsor_side", { p_token: token });
    if (r.error) throw r.error;
    d = r.data;
  } catch (e) { return vis("Noget gik galt", `<p class="lead">Siden kunne ikke hentes lige nu. Prøv igen om lidt.</p>`); }
  if (!d) return vis("Siden er ikke delt", `<p class="lead">Siden er ikke delt lige nu, eller linket er skiftet ud. Spørg den, der sendte det, om et nyt.</p>`);

  const titel = d.overskrift || `${d.barn} svømmer`;
  // Likes: ét pr. telefon, husket lokalt.
  const enhed = (() => { try { let e = localStorage.getItem("svk-enhed"); if (!e) { e = crypto.randomUUID().replace(/-/g, ""); localStorage.setItem("svk-enhed", e); } return e; } catch { return ""; } })();
  const liket = (() => { try { return new Set(JSON.parse(localStorage.getItem("svk-likes") || "[]")); } catch { return new Set(); } })();
  const like = (emne, x) => enhed ? `<button type="button" class="plike" data-emne="${emne}" data-id="${x.id}" aria-pressed="${liket.has(emne + x.id)}" aria-label="Synes godt om">👍 <span>${x.likes || ""}</span></button>` : "";
  let h = d.intro ? `<p class="lead pubintro">${esc(d.intro).replace(/\n/g, "<br>")}</p>` : "";
  if (d.maal.length) h += `<section class="pubsec"><h2>Mål</h2><ul class="pubmaal">${d.maal.map(m => `<li class="${m.naaet ? "naaet" : ""}"><span class="mk" aria-hidden="true">${m.naaet ? "✓" : ""}</span><span>${esc(m.tekst)}${m.naaet ? ` <b class="vh">nået</b>` : ""}</span>${like("maal", m)}</li>`).join("")}</ul></section>`;
  if (d.kommende.length) h += `<section class="pubsec"><h2>Kommende stævner</h2><ul class="publist">${d.kommende.map(k => `<li><b>${esc(k.navn)}</b><span class="muted">${dag(k.start)} kl. ${kl(k.start)}${k.sted ? ` · ${esc(k.sted)}` : ""}</span></li>`).join("")}</ul></section>`;
  if (d.resultater.length) h += `<section class="pubsec"><h2>Resultater</h2><ul class="publist">${d.resultater.map(r => `<li><b>${esc(r.disciplin)}${r.tid ? ` · ${esc(r.tid)}` : ""}${r.placering ? ` · nr. ${esc(r.placering)}` : ""}</b><span class="muted">${esc(r.staevne)} · ${dag(r.dato)}${r.note ? ` · ${esc(r.note)}` : ""}</span>${like("resultat", r)}</li>`).join("")}</ul></section>`;
  if (d.opslag.length) h += `<section class="pubsec"><h2>Seneste nyt</h2><ul class="pubposts">${d.opslag.map(o => `<li>${o.billede ? `<img src="${esc(o.billede)}" alt="" loading="lazy">` : ""}${o.tekst ? `<p>${esc(o.tekst).replace(/\n/g, "<br>")}</p>` : ""}<p class="muted">${dag(o.dato)}</p>${like("opslag", o)}</li>`).join("")}</ul></section>`;
  if (!h) h = `<p class="lead">Her kommer snart mål, resultater og nyt fra ${esc(d.barn)}.</p>`;
  vis(titel, `<section class="folg" id="folg" aria-live="polite"></section>` + h);
  folg(d.barn);
  document.addEventListener("click", async e => {
    const b = e.target.closest(".plike"); if (!b) return;
    b.disabled = true;
    const k = b.dataset.emne + b.dataset.id;
    try {
      const r = await sb2().rpc("like_sponsor", { p_token: token, p_emne: b.dataset.emne, p_id: Number(b.dataset.id), p_enhed: enhed });
      if (!r.error && r.data !== null) {
        liket.has(k) ? liket.delete(k) : liket.add(k);
        try { localStorage.setItem("svk-likes", JSON.stringify([...liket])); } catch {}
        b.setAttribute("aria-pressed", liket.has(k)); b.querySelector("span").textContent = r.data || "";
      }
    } catch {}
    b.disabled = false;
  });

  // ── Få besked om nyt (push) ──────────────────────────────────────
  async function folg(barn) {
    const el = $("#folg");
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const app = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const kan = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    let reg = null, sub = null, besked = "";
    if (kan) { try { reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }); await navigator.serviceWorker.ready; sub = await reg.pushManager.getSubscription(); } catch {} }
    const tegn = () => {
      let inner;
      if (ios && !app) inner = `<p><b>Få besked, når der er nyt fra ${esc(barn)}.</b> På iPhone: tryk på <b>Del-knappen</b> nederst, vælg <b>Føj til hjemmeskærm</b>, og åbn siden fra ikonet. Tryk så på knappen her.</p>`;
      else if (!kan) inner = `<p>Din browser kan ikke give beskeder. Brug Chrome på Android eller Safari på iPhone.</p>`;
      else if (Notification.permission === "denied") inner = `<p>Beskeder er blokeret. Slå dem til i telefonens indstillinger, hvis du vil have besked om nyt.</p>`;
      else if (sub) inner = `<p><b>Du får besked, når der er nyt fra ${esc(barn)}.</b></p><button type="button" class="linkbtn dark" id="folg-fra">Slå beskeder fra</button>`;
      else inner = `<p><b>Vil du have besked, når der er nyt fra ${esc(barn)}?</b> Nye resultater, mål og billeder.</p><button type="button" class="pbtn" id="folg-til">Få besked om nyt</button>`;
      el.innerHTML = inner + (besked ? `<p class="muted">${esc(besked)}</p>` : "");
      el.querySelector("#folg-til")?.addEventListener("click", til);
      el.querySelector("#folg-fra")?.addEventListener("click", fra);
    };
    const b64 = s => { const p = "=".repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, c => c.charCodeAt(0)); };
    async function til() {
      try {
        if (await Notification.requestPermission() !== "granted") throw new Error("Du sagde nej til beskeder.");
        const { publicKey } = await fetch(`${C.supabaseUrl}/functions/v1/push`).then(r => r.json());
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
        const j = sub.toJSON();
        const r = await sb2().rpc("gem_sponsor_push", { p_token: token, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
        if (r.error || r.data === false) throw new Error("Beskeder kunne ikke slås til. Siden er måske ikke delt længere.");
        besked = "";
      } catch (e) { besked = e.message; sub = null; }
      tegn();
    }
    async function fra() {
      try { const ep = sub.endpoint; await sub.unsubscribe(); await sb2().rpc("slet_sponsor_push", { p_endpoint: ep }); sub = null; besked = "Beskeder er slået fra."; } catch (e) { besked = e.message; }
      tegn();
    }
    tegn();
  }
})();

// Admin-Seite: Musik steuern, Warteliste aufräumen, No-Gos, Party, Spotify
const $ = (id) => document.getElementById(id);

// Anmeldung: Das Passwort wird nur einmal geschickt, danach gilt ein Zugang für 12 Stunden
function getToken() {
  try {
    const t = JSON.parse(localStorage.getItem("daroAdmin") || "null");
    if (t && t.expiresAt > Date.now()) return t.token;
  } catch (e) {}
  return "";
}
function setToken(t) {
  try {
    if (t) localStorage.setItem("daroAdmin", JSON.stringify(t));
    else localStorage.removeItem("daroAdmin");
  } catch (e) {}
}

async function api(path, body) {
  const res = await fetch(API_BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Admin-Token": getToken() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    setToken(null);
    showLogin();
    throw new Error(data.error || "Bitte neu anmelden");
  }
  if (!res.ok) throw new Error(data.error || "Fehler " + res.status);
  return data;
}

let toastTimer = null;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 5000);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function showLogin() {
  $("loginBox").classList.remove("hidden");
  $("adminBox").classList.add("hidden");
}

// Knopf, der eine Admin-Aktion ausführt und danach neu lädt
function action(label, cls, path, body, doneText, confirmText) {
  const b = el("button", cls, label);
  b.addEventListener("click", async () => {
    if (confirmText && !confirm(confirmText)) return;
    b.disabled = true;
    try {
      await api(path, body);
      if (doneText) toast(doneText);
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

function renderNow(st) {
  const box = $("now");
  box.replaceChildren();
  if (!st.now) {
    box.appendChild(el("p", "idle", "Gerade läuft nichts."));
    return;
  }
  const wrap = el("div", "nowplaying");
  const img = el("img", "cover");
  if (st.now.track.image) img.src = st.now.track.image;
  img.alt = "";
  const txt = el("div");
  txt.append(
    el("div", "label", st.now.isPlaying ? "Läuft gerade" : "Pausiert"),
    el("div", "title", st.now.track.title),
    el("div", "artist", st.now.track.artist)
  );
  wrap.append(img, txt);
  box.appendChild(wrap);
}

function renderQueue(st) {
  const box = $("queue");
  box.replaceChildren();
  if (st.upNext) {
    const row = el("div", "adminrow");
    const top = el("div", "top");
    const img = el("img", "cover");
    if (st.upNext.track.image) img.src = st.upNext.track.image;
    img.alt = "";
    const info = el("div", "info");
    info.append(el("div", "t", st.upNext.track.title), el("div", "a", st.upNext.track.artist), el("span", "tag", "Schon an Spotify gegeben"));
    top.append(el("div", "pos", "»"), img, info);
    row.appendChild(top);
    box.appendChild(row);
  }
  st.queue.forEach((w, i) => {
    const row = el("div", "adminrow");
    const top = el("div", "top");
    const img = el("img", "cover");
    if (w.track.image) img.src = w.track.image;
    img.alt = "";
    const info = el("div", "info");
    info.append(el("div", "t", w.track.title), el("div", "a", w.track.artist + "  (Votes: " + w.score + ")"));
    const isVip = (lastStatus.vipWishes || []).includes(w.wishId);
    const who = (lastStatus.wishLabels || {})[w.wishId] || "";
    const fromPhone = who.startsWith("Gast") || who.startsWith("VIP");
    if (who) info.appendChild(el("span", isVip ? "tag" : "who", who));
    top.append(el("div", "pos", String(i + 1)), img, info);
    const btns = el("div", "btnrow");
    btns.appendChild(action("Löschen", "quiet", "/api/admin/remove", { wishId: w.wishId }, "Gelöscht"));
    if (fromPhone && !isVip) btns.appendChild(vipButton(w));
    btns.appendChild(action("Song sperren", "danger", "/api/admin/remove", { wishId: w.wishId, banTrack: true }, "Song gelöscht und für heute gesperrt"));
    if (fromPhone) {
      btns.appendChild(action("Handy sperren", "danger", "/api/admin/remove", { wishId: w.wishId, blockDevice: true }, "Handy gesperrt, alle seine Wünsche gelöscht",
        "Alle Wünsche von diesem Handy löschen und das Handy für weitere Wünsche sperren?"));
    }
    row.append(top, btns);
    box.appendChild(row);
  });
  if (!st.upNext && !st.queue.length) box.appendChild(el("p", "empty", "Keine Wünsche."));
}

// VIP-Knopf: fragt nach einem Namen, z. B. "Brautpaar"
function vipButton(w) {
  const b = el("button", "quiet", "VIP machen");
  b.addEventListener("click", async () => {
    const name = prompt("Name für dieses Handy (zum Beispiel Brautpaar). Darf leer bleiben.", "");
    if (name === null) return;
    b.disabled = true;
    try {
      await api("/api/admin/vip-device", { wishId: w.wishId, name });
      toast("Dieses Handy ist jetzt VIP");
      await refresh();
    } catch (e) {
      toast(e.message);
      b.disabled = false;
    }
  });
  return b;
}

function renderNoGo(s) {
  const list = $("nogoList");
  list.replaceChildren();
  if (!s.noGoArtists.length) list.appendChild(el("span", "hint", "Noch keine."));
  for (const name of s.noGoArtists) {
    const chip = el("span", "chip", name);
    chip.appendChild(action("Freigeben", "", "/api/admin/nogo", { removeArtist: name }, name + " ist wieder erlaubt"));
    list.appendChild(chip);
  }
  const tl = $("nogoTracks");
  tl.replaceChildren();
  if (!s.noGoTracks.length) tl.appendChild(el("span", "hint", "Noch keine."));
  for (const t of s.noGoTracks) {
    const chip = el("span", "chip", t.title + " (" + t.artist + ")");
    chip.appendChild(action("Freigeben", "", "/api/admin/nogo", { removeTrack: t.id }, "Song ist wieder erlaubt"));
    tl.appendChild(chip);
  }
  $("blockedInfo").textContent = s.blockedCount === 1 ? "1 Handy ist gesperrt." : s.blockedCount + " Handys sind gesperrt.";
}

function setStatus(id, ok, okText, badText) {
  const e = $(id);
  e.textContent = ok ? okText : badText;
  e.className = ok ? "status-ok" : "status-bad";
}

let lastStatus = {};
async function refresh() {
  const s = await api("/api/admin/status");
  lastStatus = s;
  $("loginBox").classList.add("hidden");
  $("adminBox").classList.remove("hidden");

  setStatus("spotifyStatus", s.spotifyConnected, "Spotify ist verbunden.", "Spotify ist nicht verbunden.");
  $("connectBtn").textContent = s.spotifyConnected ? "Neu verbinden" : "Mit Spotify verbinden";
  $("fallbackStatus").textContent = s.fallbackUri ? "Gespeichert: " + (s.fallbackName || s.fallbackUri) : "Noch keine Ersatz-Playlist gespeichert.";
  setStatus("runStatus", s.running, "Automatik läuft.", "Automatik ist aus.");

  const err = $("lastError");
  if (s.lastError) {
    err.textContent = "Letzter Fehler um " + new Date(s.lastError.at).toLocaleTimeString("de-DE") + ": " + s.lastError.message;
    err.classList.remove("hidden");
  } else {
    err.classList.add("hidden");
  }

  renderNow(s.state);
  renderQueue(s.state);
  renderNoGo(s);
  // Warnbalken
  const wl = $("warnList");
  wl.replaceChildren();
  for (const w of s.warnings || []) wl.appendChild(el("p", null, w));
  $("warnings").classList.toggle("hidden", !(s.warnings || []).length);
  // Schalter
  const wt = $("wishToggle");
  wt.textContent = s.wishesClosed ? "Wünsche wieder öffnen" : "Wünsche schließen";
  wt.classList.toggle("closed-on", s.wishesClosed);
  wt.dataset.closed = s.wishesClosed ? "1" : "";
  if (document.activeElement !== $("maxMinutes")) $("maxMinutes").value = String(s.maxMinutes);
  $("hideExplicit").checked = !!s.hideExplicit;
  $("eventInfo").textContent = s.eventName ? "Aktuell: " + s.eventName : "Noch keine Veranstaltung benannt.";
  $("qrTitle").textContent = s.eventName || "Musikwünsche";
  $("vipInfo").textContent = s.vipCount === 1 ? "1 Handy ist VIP." : s.vipCount + " Handys sind VIP.";
}

// ---------- Knöpfe ----------
$("loginForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const res = await fetch(API_BASE + "/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: $("pw").value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Anmeldung fehlgeschlagen");
    setToken({ token: data.token, expiresAt: data.expiresAt });
    $("pw").value = "";
    await refresh();
  } catch (e) {
    toast(e.message);
  }
});

function simple(id, path, body, doneText) {
  $(id).addEventListener("click", async () => {
    const b = $(id);
    b.disabled = true;
    try {
      const r = await api(path, body);
      toast(typeof doneText === "function" ? doneText(r) : doneText);
      refresh().catch(() => {});
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  });
}

simple("skipBtn", "/api/admin/skip", {}, (r) => (r.playing ? "Jetzt kommt: " + r.playing : "Übersprungen"));
simple("pauseBtn", "/api/admin/pause", {}, "Pausiert");
simple("resumeBtn", "/api/admin/pause", { resume: true }, "Läuft weiter");
simple("startBtn", "/api/admin/start", {}, (r) => "Party läuft auf: " + r.device);
simple("stopBtn", "/api/admin/stop", {}, "Automatik gestoppt. Spotify spielt einfach weiter.");
simple("unblockBtn", "/api/admin/unblock", {}, "Alle Handys sind wieder freigegeben");

// ---------- Schalter ----------
$("wishToggle").addEventListener("click", async () => {
  const closing = !$("wishToggle").dataset.closed;
  try {
    await api("/api/admin/options", { wishesClosed: closing });
    toast(closing ? "Wünsche sind geschlossen" : "Wünsche sind wieder offen");
    refresh();
  } catch (e) {
    toast(e.message);
  }
});
$("maxMinutes").addEventListener("change", async () => {
  try {
    await api("/api/admin/options", { maxMinutes: Number($("maxMinutes").value) });
    toast($("maxMinutes").value === "0" ? "Keine Längengrenze mehr" : "Höchstens " + $("maxMinutes").value + " Minuten");
  } catch (e) {
    toast(e.message);
  }
});
$("hideExplicit").addEventListener("change", async () => {
  try {
    await api("/api/admin/options", { hideExplicit: $("hideExplicit").checked });
    toast($("hideExplicit").checked ? "Explizite Songs sind ausgeblendet" : "Explizite Songs sind wieder sichtbar");
  } catch (e) {
    toast(e.message);
  }
});

// ---------- QR-Code groß zeigen ----------
function showQr() {
  const url = location.origin + "/";
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  $("qrBox").innerHTML = qr.createSvgTag({ cellSize: 10, margin: 4, scalable: true });
  $("qrOverlay").classList.remove("hidden");
  // Bildschirm nicht ausgehen lassen, solange der QR-Code zu sehen ist
  if (navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => (window._wake = l)).catch(() => {});
}
$("qrBtn").addEventListener("click", showQr);
$("qrClose").addEventListener("click", () => {
  $("qrOverlay").classList.add("hidden");
  if (window._wake) window._wake.release().catch(() => {});
});

// ---------- Neue Veranstaltung ----------
$("eventForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const name = $("eventName").value.trim();
  if (!name) {
    toast("Bitte einen Namen für die Veranstaltung eingeben.");
    return;
  }
  if (!confirm("Neue Veranstaltung „" + name + "“ starten? Die Warteliste wird geleert und VIPs sowie Sperren werden zurückgesetzt.")) return;
  try {
    await api("/api/admin/event", { name });
    $("eventName").value = "";
    toast("Neue Veranstaltung gestartet");
    refresh();
  } catch (e) {
    toast(e.message);
  }
});

// ---------- Playlist in die Warteliste laden ----------
$("importBtn").addEventListener("click", async () => {
  const b = $("importBtn");
  b.disabled = true;
  b.textContent = "Lädt …";
  try {
    const r = await api("/api/admin/import", { link: $("importLink").value });
    $("importLink").value = "";
    toast(r.added + " Songs geladen" + (r.skipped ? ", " + r.skipped + " übersprungen (schon drauf oder No-Go)" : ""));
    refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
    b.textContent = "Songs laden";
  }
});

// ---------- Selbst einen Song hinzufügen ----------
let addTimer = null;
let addSeq = 0;
async function adminSearch(q) {
  const seq = ++addSeq;
  try {
    const { results } = await api("/api/search?admin=1&q=" + encodeURIComponent(q));
    if (seq !== addSeq) return;
    const list = $("addResults");
    list.replaceChildren();
    list.classList.remove("hidden");
    if (!results.length) list.appendChild(el("li", "empty", "Nichts gefunden."));
    for (const t of results) {
      const li = el("li", "result");
      const img = el("img", "cover");
      if (t.image) img.src = t.image;
      img.alt = "";
      const info = el("div", "info");
      info.append(el("div", "t", t.title), el("div", "a", t.artist));
      const b = el("button", "add");
      b.setAttribute("aria-label", "Hinzufügen: " + t.title);
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          const r = await api("/api/admin/add", { trackId: t.id });
          b.classList.add("done");
          b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
          toast(r.message);
          refresh();
        } catch (e) {
          b.disabled = false;
          toast(e.message);
        }
      });
      li.append(img, info, b);
      list.appendChild(li);
    }
  } catch (e) {
    if (seq === addSeq) toast(e.message);
  }
}
$("addQ").addEventListener("input", () => {
  clearTimeout(addTimer);
  const q = $("addQ").value.trim();
  if (q.length < 2) {
    $("addResults").replaceChildren();
    $("addResults").classList.add("hidden");
    return;
  }
  addTimer = setTimeout(() => adminSearch(q), 300);
});
$("addForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const q = $("addQ").value.trim();
  if (q.length >= 2) {
    $("addQ").blur();
    adminSearch(q);
  }
});

// VIP-Link teilen (WhatsApp usw.) oder kopieren
$("vipShareBtn").addEventListener("click", async () => {
  try {
    const r = await api("/api/admin/vip-code", {});
    const link = location.origin + "/?vip=" + r.code;
    if (navigator.share) {
      await navigator.share({ title: "VIP für die Musikwünsche", text: "Mit diesem Link können Sie unbegrenzt Songs wünschen:", url: link });
    } else {
      await navigator.clipboard.writeText(link);
      toast("VIP-Link kopiert");
    }
  } catch (e) {
    if (e.name !== "AbortError") toast(e.message);
  }
});

$("vipResetBtn").addEventListener("click", async () => {
  if (!confirm("Alle VIP-Handys verlieren ihre Rechte, und der alte VIP-Link gilt nicht mehr. Fortfahren?")) return;
  try {
    await api("/api/admin/vip-reset", {});
    toast("VIPs zurückgesetzt. Es gibt einen neuen VIP-Link.");
    refresh();
  } catch (e) {
    toast(e.message);
  }
});

$("nogoForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const name = $("nogoName").value.trim();
  if (!name) return;
  try {
    await api("/api/admin/nogo", { addArtist: name });
    $("nogoName").value = "";
    toast(name + " ist gesperrt");
    refresh();
  } catch (e) {
    toast(e.message);
  }
});

$("saveFallback").addEventListener("click", async () => {
  try {
    await api("/api/admin/settings", { fallback: $("fallback").value });
    $("fallback").value = "";
    toast("Ersatz-Playlist gespeichert");
    refresh();
  } catch (e) {
    toast(e.message);
  }
});

$("connectBtn").addEventListener("click", async () => {
  try {
    const r = await api("/api/admin/spotify-login", {});
    location.href = r.url;
  } catch (e) {
    toast(e.message);
  }
});

$("logoutBtn").addEventListener("click", async () => {
  try { await api("/api/admin/logout", {}); } catch (e) {}
  setToken(null);
  showLogin();
});

// Rückmeldung nach dem Spotify-Login
const params = new URLSearchParams(location.search);
if (params.get("spotify") === "ok") toast("Spotify ist verbunden");
if (params.get("spotify") === "fehler") toast("Spotify-Verbindung hat nicht geklappt. Bitte nochmal versuchen.");
if (params.has("spotify")) history.replaceState(null, "", location.pathname);

if (getToken()) refresh().catch((e) => toast(e.message));

// Live-Verbindung: Sobald sich etwas ändert (Songwechsel, neuer Wunsch, Vote), sofort neu laden
let liveWs = null;
let liveTimer = null;
function liveConnect() {
  if (liveWs && liveWs.readyState <= 1) return;
  try {
    liveWs = new WebSocket(API_BASE.replace(/^http/, "ws") + "/api/live");
  } catch (e) {
    return;
  }
  liveWs.onmessage = (ev) => {
    if (ev.data === "pong" || !getToken()) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => refresh().catch(() => {}), 300);
  };
  liveWs.onclose = () => {
    liveWs = null;
    if (document.visibilityState === "visible") setTimeout(liveConnect, 5000);
  };
}
liveConnect();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    liveConnect();
    if (getToken()) refresh().catch(() => {});
  }
});
setInterval(() => {
  if (liveWs && liveWs.readyState === 1) liveWs.send("ping");
}, 50000);
setInterval(() => {
  if (getToken() && document.visibilityState === "visible") refresh().catch(() => {});
}, 10000);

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

function mmss(ms) {
  const x = Math.max(0, Math.round(ms / 1000));
  return Math.floor(x / 60) + ":" + String(x % 60).padStart(2, "0");
}

function coverImg(track, cls) {
  const img = el("img", cls);
  if (track.image) img.src = track.image;
  img.alt = "";
  img.loading = "lazy";
  return img;
}

// ---------- Läuft gerade, mit Fortschritt ----------
let nowKey = "";
let nowClock = null;
function renderNow(st) {
  const box = $("now");
  const n = st.now;
  nowClock = n ? { p: n.progressMs || 0, at: Date.now(), d: n.track.durationMs || 0, playing: n.isPlaying } : null;
  // Knopf Pause / Weiter passend zum Zustand
  $("transport").classList.toggle("hidden", !n);
  $("playBtn").replaceChildren();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", n && n.isPlaying ? "M6 5h4v14H6zM14 5h4v14h-4z" : "M7 5v14l12-7z");
  svg.appendChild(path);
  $("playBtn").append(svg, n && n.isPlaying ? "Pause" : "Weiter");
  $("playBtn").dataset.playing = n && n.isPlaying ? "1" : "";

  const key = JSON.stringify(n && [n.track.id, n.isPlaying]);
  if (key === nowKey) return tickNow();
  nowKey = key;
  box.replaceChildren();
  if (!n) {
    box.appendChild(el("p", "idle", "Gerade läuft nichts."));
    return;
  }
  const wrap = el("div", "nowplaying");
  const txt = el("div", "nowtext");
  txt.append(el("div", "label", n.isPlaying ? "Läuft gerade" : "Pausiert"), el("div", "title", n.track.title), el("div", "artist", n.track.artist));
  wrap.append(coverImg(n.track, "cover"), txt);
  const bar = el("div", "progress");
  const b = el("div", "bar");
  b.appendChild(el("div", "fill"));
  bar.append(el("span", "t0"), b, el("span", "t1"));
  box.append(wrap, bar);
  tickNow();
}
function tickNow() {
  const bar = document.querySelector("#now .progress");
  if (!bar || !nowClock) return;
  const p = Math.min(nowClock.d, nowClock.p + (nowClock.playing ? Date.now() - nowClock.at : 0));
  bar.querySelector(".fill").style.width = (nowClock.d ? (100 * p) / nowClock.d : 0) + "%";
  bar.querySelector(".t0").textContent = mmss(p);
  bar.querySelector(".t1").textContent = "-" + mmss(nowClock.d - p);
}
setInterval(tickNow, 1000);

// ---------- Warteliste: kompakt, Aktionen hinter den drei Punkten ----------
let queueKey = "";
function renderQueue(st) {
  const box = $("queue");
  const labels = lastStatus.wishLabels || {};
  const key = JSON.stringify([st.upNext && st.upNext.wishId, st.queue.map((w) => [w.wishId, w.score, w.pinned, labels[w.wishId]]), lastStatus.vipWishes]);
  const total = st.queue.length + (st.upNext ? 1 : 0);
  $("queueCount").textContent = st.queue.length ? (st.queue.length === 1 ? "1 Wunsch" : st.queue.length + " Wünsche") : "";
  $("queueBadge").textContent = String(st.queue.length);
  $("queueBadge").classList.toggle("hidden", !st.queue.length);
  if (key === queueKey) return;
  queueKey = key;
  box.replaceChildren();
  if (st.upNext) {
    const row = el("div", "qrow");
    const info = el("div", "info");
    info.append(el("div", "t", st.upNext.track.title), el("div", "a", st.upNext.track.artist), el("span", "tag", "Kommt gleich"));
    row.append(el("div", "pos", "»"), coverImg(st.upNext.track, "cover"), info, el("div"), el("div"));
    box.appendChild(row);
  }
  st.queue.forEach((w, i) => {
    const row = el("div", "qrow");
    const info = el("div", "info");
    const who = labels[w.wishId] || "";
    const a = el("div", "a");
    if (w.pinned) a.appendChild(el("span", "pin", "Oben"));
    a.append(who ? who + ", " + w.track.artist : w.track.artist);
    info.append(el("div", "t", w.track.title), a);
    const sc = el("div", "score" + (w.score > 0 ? " plus" : w.score < 0 ? " minus" : ""), (w.score > 0 ? "+" : "") + w.score);
    sc.title = "Votes";
    const more = el("button", "more-btn");
    more.type = "button";
    more.setAttribute("aria-label", "Aktionen für " + w.track.title);
    more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/></svg>';
    more.addEventListener("click", () => openSheet(w));
    row.append(el("div", "pos", String(i + 1)), coverImg(w.track, "cover"), info, sc, more);
    box.appendChild(row);
  });
  if (!total) box.appendChild(el("p", "empty", "Noch keine Wünsche."));
}

// ---------- Aktionsblatt für einen Wunsch ----------
function closeSheet() {
  $("sheet").classList.add("hidden");
  $("sheetBody").replaceChildren();
}
$("sheet").addEventListener("click", (ev) => {
  if (ev.target === $("sheet")) closeSheet();
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") closeSheet();
});

function sheetButton(label, cls, fn) {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      toast(e.message);
      b.disabled = false;
    }
  });
  return b;
}

function openSheet(w) {
  const body = $("sheetBody");
  body.replaceChildren();
  const head = el("div", "head");
  const ht = el("div");
  const who = (lastStatus.wishLabels || {})[w.wishId] || "";
  ht.append(el("div", "t", w.track.title), el("div", "a", w.track.artist + (who ? ", " + who : "")));
  head.append(coverImg(w.track, "cover"), ht);
  body.appendChild(head);

  const isVip = (lastStatus.vipWishes || []).includes(w.wishId);
  const fromPhone = who.startsWith("Gast") || who.startsWith("VIP");
  const run = async (path, data, text) => {
    await api(path, data);
    closeSheet();
    toast(text);
    refresh().catch(() => {});
  };

  body.appendChild(sheetButton(w.pinned ? "Wieder normal einsortieren" : "Ganz nach oben", "", () =>
    run("/api/admin/pin", { wishId: w.wishId }, w.pinned ? "Wieder normal einsortiert" : "Kommt als Nächstes dran")));

  if (fromPhone && !isVip) {
    const vip = sheetButton("Handy zum VIP machen", "quiet", async () => {
      // Name abfragen, direkt im Blatt
      vip.remove();
      const lab = el("label", null, "Name für dieses Handy (darf leer bleiben)");
      const inp = el("input");
      inp.type = "text";
      inp.maxLength = 30;
      inp.placeholder = "z. B. Brautpaar";
      lab.htmlFor = inp.id = "vipName";
      const ok = sheetButton("VIP speichern", "", () => run("/api/admin/vip-device", { wishId: w.wishId, name: inp.value.trim() }, "Dieses Handy ist jetzt VIP"));
      body.insertBefore(ok, cancel);
      body.insertBefore(inp, ok);
      body.insertBefore(lab, inp);
      inp.focus();
    });
    body.appendChild(vip);
  }

  body.appendChild(sheetButton("Wunsch löschen", "quiet", () => run("/api/admin/remove", { wishId: w.wishId }, "Gelöscht")));
  body.appendChild(sheetButton("Song löschen und sperren", "danger", () =>
    run("/api/admin/remove", { wishId: w.wishId, banTrack: true }, "Song gelöscht und für heute gesperrt")));
  if (fromPhone) {
    body.appendChild(sheetButton("Handy sperren", "danger", async () => {
      if (!confirm("Alle Wünsche von diesem Handy löschen und das Handy für weitere Wünsche sperren?")) throw new Error("Abgebrochen");
      await run("/api/admin/remove", { wishId: w.wishId, blockDevice: true }, "Handy gesperrt, alle seine Wünsche gelöscht");
    }));
  }
  const cancel = el("button", "quiet cancel", "Abbrechen");
  cancel.type = "button";
  cancel.addEventListener("click", closeSheet);
  body.appendChild(cancel);
  $("sheet").classList.remove("hidden");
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
  $("queueClearBtn").classList.toggle("hidden", !s.queueBlocked);
  $("headEvent").textContent = s.eventName || "DaRo VT Musikwünsche";
  setStatus("credsStatus", s.appCreds !== "fehlt", "Eingetragen (" + s.appClientId + ")" + (s.appCreds === "cloudflare" ? ", kommt noch von Cloudflare. Einmal hier eintragen, dann ist es sicher." : "."), "Fehlt. Ohne diese Daten geht die Suche nicht.");
  setStatus("mailStatus", s.mailSetup, "Eingerichtet. Der Link geht an " + s.mailTo + ".", "Noch nicht eingerichtet.");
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
$("playBtn").addEventListener("click", async () => {
  const b = $("playBtn");
  const playing = !!b.dataset.playing;
  b.disabled = true;
  try {
    await api("/api/admin/pause", playing ? {} : { resume: true });
    toast(playing ? "Pausiert" : "Läuft weiter");
    await refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
  }
});

// ---------- Reiter ----------
function showTab(name) {
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", b.dataset.tab === name ? "true" : "false");
  for (const p of document.querySelectorAll("[data-panel]")) p.classList.toggle("hidden", p.dataset.panel !== name);
  try { localStorage.setItem("daroAdminTab", name); } catch (e) {}
}
for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => {
  showTab(b.dataset.tab);
  window.scrollTo({ top: Math.min(window.scrollY, document.querySelector(".tabs").offsetTop) });
});
let startTab = "live";
try { startTab = localStorage.getItem("daroAdminTab") || "live"; } catch (e) {}
showTab(["live", "add", "rules", "setup"].includes(startTab) ? startTab : "live");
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

// ---------- Passwort vergessen: Anmeldung mit Spotify ----------
$("forgotBtn").addEventListener("click", async () => {
  const b = $("forgotBtn");
  b.disabled = true;
  try {
    const res = await fetch(API_BASE + "/api/admin/reset-start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Das hat nicht geklappt.");
    if (data.mailed) {
      toast("Link ist per E-Mail unterwegs an " + data.to + ". Er gilt 30 Minuten.");
      setTimeout(() => (b.disabled = false), 60000);
      return;
    }
    location.href = data.url;
  } catch (e) {
    toast(e.message);
    b.disabled = false;
  }
});

async function resetLogin(code) {
  try {
    const res = await fetch(API_BASE + "/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetCode: code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Anmeldung fehlgeschlagen");
    setToken({ token: data.token, expiresAt: data.expiresAt });
    await refresh();
    showTab("setup");
    $("pwSection").scrollIntoView({ block: "start" });
    $("newPw").focus();
    toast("Angemeldet. Bitte jetzt ein neues Passwort festlegen.");
  } catch (e) {
    toast(e.message);
  }
}

$("queueClearBtn").addEventListener("click", async () => {
  try {
    await api("/api/admin/queue-clear", {});
    toast("Ok, Wünsche gehen wieder normal über die Warteschlange");
    refresh().catch(() => {});
  } catch (e) {
    toast(e.message);
  }
});

$("credsForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const b = ev.submitter || $("credsForm").querySelector("button");
  b.disabled = true;
  try {
    await api("/api/admin/app-creds", { clientId: $("clientId").value, clientSecret: $("clientSecret").value });
    $("clientId").value = "";
    $("clientSecret").value = "";
    toast("Spotify-App-Daten geprüft und gespeichert");
    refresh().catch(() => {});
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
  }
});

$("mailForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const b = ev.submitter || $("mailForm").querySelector("button");
  b.disabled = true;
  b.textContent = "Schickt Test-Mail …";
  try {
    const r = await api("/api/admin/mail", { user: $("mailUser").value, pass: $("mailPass").value });
    $("mailPass").value = "";
    toast("Gespeichert. Test-Mail an " + r.to + " ist raus.");
    refresh().catch(() => {});
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
    b.textContent = "Speichern und Test-Mail schicken";
  }
});

$("pwForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const a = $("newPw").value;
  if (a.length < 8) return toast("Das Passwort braucht mindestens 8 Zeichen.");
  if (a !== $("newPw2").value) return toast("Die beiden Passwörter sind nicht gleich.");
  try {
    await api("/api/admin/password", { password: a });
    $("newPw").value = "";
    $("newPw2").value = "";
    toast("Neues Passwort gespeichert");
  } catch (e) {
    toast(e.message);
  }
});

// Rückmeldung nach dem Spotify-Login
const params = new URLSearchParams(location.search);
const resetParam = params.get("reset");
if (resetParam === "fehler") toast("Das war nicht das Spotify-Konto, das mit der App verbunden ist.");
else if (resetParam) resetLogin(resetParam);
if (params.has("reset")) history.replaceState(null, "", location.pathname);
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

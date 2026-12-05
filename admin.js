// Admin-Seite: Musik steuern, Warteliste aufräumen, No-Gos, Party, Spotify
const $ = (id) => document.getElementById(id);

function getPw() {
  try { return sessionStorage.getItem("daroAdminPw") || ""; } catch (e) { return ""; }
}
function setPw(pw) {
  try {
    if (pw) sessionStorage.setItem("daroAdminPw", pw);
    else sessionStorage.removeItem("daroAdminPw");
  } catch (e) {}
}

async function api(path, body) {
  const res = await fetch(API_BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Admin-Password": getPw() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    setPw("");
    showLogin();
    throw new Error("Falsches Passwort");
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
    info.append(el("div", "t", w.track.title), el("div", "a", w.track.artist + "  (Stimmen: " + w.score + ")"));
    top.append(el("div", "pos", String(i + 1)), img, info);
    const btns = el("div", "btnrow");
    btns.append(
      action("Löschen", "quiet", "/api/admin/remove", { wishId: w.wishId }, "Gelöscht"),
      action("Song sperren", "danger", "/api/admin/remove", { wishId: w.wishId, banTrack: true }, "Song gelöscht und für heute gesperrt"),
      action("Handy sperren", "danger", "/api/admin/remove", { wishId: w.wishId, blockDevice: true }, "Handy gesperrt, alle seine Wünsche gelöscht",
        "Alle Wünsche von diesem Handy löschen und das Handy für weitere Wünsche sperren?")
    );
    row.append(top, btns);
    box.appendChild(row);
  });
  if (!st.upNext && !st.queue.length) box.appendChild(el("p", "empty", "Keine Wünsche."));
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

async function refresh() {
  const s = await api("/api/admin/status");
  $("loginBox").classList.add("hidden");
  $("adminBox").classList.remove("hidden");

  setStatus("spotifyStatus", s.spotifyConnected, "Spotify ist verbunden.", "Spotify ist nicht verbunden.");
  $("connectBtn").textContent = s.spotifyConnected ? "Neu verbinden" : "Mit Spotify verbinden";
  $("fallbackStatus").textContent = s.fallbackUri ? "Gespeichert: " + (s.fallbackName || s.fallbackUri) : "Noch keine Ersatz-Playlist gespeichert.";
  setStatus("runStatus", s.running, "Automatik läuft.", "Automatik ist aus.");

  const err = $("lastError");
  if (s.lastError && s.running) {
    err.textContent = "Letzter Fehler um " + new Date(s.lastError.at).toLocaleTimeString("de-DE") + ": " + s.lastError.message;
    err.classList.remove("hidden");
  } else {
    err.classList.add("hidden");
  }

  renderNow(s.state);
  renderQueue(s.state);
  renderNoGo(s);
}

// ---------- Knöpfe ----------
$("loginForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  setPw($("pw").value);
  try {
    await refresh();
    $("pw").value = "";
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
      setTimeout(() => refresh().catch(() => {}), 1500);
    } catch (e) {
      toast(e.message);
    } finally {
      b.disabled = false;
    }
  });
}

simple("skipBtn", "/api/admin/skip", {}, "Übersprungen");
simple("pauseBtn", "/api/admin/pause", {}, "Pausiert");
simple("resumeBtn", "/api/admin/pause", { resume: true }, "Läuft weiter");
simple("startBtn", "/api/admin/start", {}, (r) => "Party läuft auf: " + r.device);
simple("stopBtn", "/api/admin/stop", {}, "Automatik gestoppt. Spotify spielt einfach weiter.");
simple("unblockBtn", "/api/admin/unblock", {}, "Alle Handys sind wieder freigegeben");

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

$("logoutBtn").addEventListener("click", () => {
  setPw("");
  showLogin();
});

// Rückmeldung nach dem Spotify-Login
const params = new URLSearchParams(location.search);
if (params.get("spotify") === "ok") toast("Spotify ist verbunden");
if (params.get("spotify") === "fehler") toast("Spotify-Verbindung hat nicht geklappt. Bitte nochmal versuchen.");
if (params.has("spotify")) history.replaceState(null, "", location.pathname);

if (getPw()) refresh().catch((e) => toast(e.message));
setInterval(() => {
  if (getPw() && document.visibilityState === "visible") refresh().catch(() => {});
}, 10000);

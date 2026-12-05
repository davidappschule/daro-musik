// Admin-Seite: Spotify verbinden, Ersatz-Playlist, Party starten/stoppen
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

function showLogin() {
  $("loginBox").classList.remove("hidden");
  $("adminBox").classList.add("hidden");
}

function songLine(track, extra) {
  const row = document.createElement("div");
  row.className = "song";
  const info = document.createElement("div");
  info.className = "info";
  const t = document.createElement("div");
  t.className = "title";
  t.textContent = (extra ? extra + " " : "") + track.title;
  const a = document.createElement("div");
  a.className = "artist";
  a.textContent = track.artist;
  info.append(t, a);
  row.appendChild(info);
  return row;
}

function setText(el, text, cls) {
  el.textContent = text;
  el.className = cls || "";
}

async function refresh() {
  const s = await api("/api/admin/status");
  $("loginBox").classList.add("hidden");
  $("adminBox").classList.remove("hidden");

  setText($("spotifyStatus"), s.spotifyConnected ? "✓ Spotify ist verbunden" : "✗ Spotify ist noch nicht verbunden", s.spotifyConnected ? "ok" : "bad");
  $("connectBtn").textContent = s.spotifyConnected ? "Neu verbinden" : "Mit Spotify verbinden";

  $("fallbackStatus").textContent = s.fallbackUri
    ? "Gespeichert: " + (s.fallbackName || s.fallbackUri)
    : "Noch keine Ersatz-Playlist gespeichert.";

  setText($("runStatus"), s.running ? "✓ Automatik läuft" : "Automatik ist aus", s.running ? "ok" : "");

  const err = $("lastError");
  if (s.lastError && s.running) {
    err.textContent = "Letzter Fehler (" + new Date(s.lastError.at).toLocaleTimeString("de-DE") + "): " + s.lastError.message;
    err.classList.remove("hidden");
  } else {
    err.classList.add("hidden");
  }

  const st = s.state;
  const now = $("now");
  now.replaceChildren();
  if (st.now) now.appendChild(songLine(st.now.track, st.now.isPlaying ? "▶" : "⏸"));
  else now.innerHTML = '<div class="empty">Nichts.</div>';

  const q = $("queue");
  q.replaceChildren();
  if (st.upNext) q.appendChild(songLine(st.upNext.track, "Kommt gleich:"));
  st.queue.forEach((w, i) => q.appendChild(songLine(w.track, i + 1 + ".")));
  if (!st.upNext && !st.queue.length) q.innerHTML = '<div class="empty">Leer.</div>';
}

$("loginBox").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  setPw($("pw").value);
  try {
    await refresh();
    $("pw").value = "";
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

$("startBtn").addEventListener("click", async () => {
  const b = $("startBtn");
  b.disabled = true;
  try {
    const r = await api("/api/admin/start", {});
    toast("Party läuft auf: " + r.device);
    refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
  }
});

$("stopBtn").addEventListener("click", async () => {
  try {
    await api("/api/admin/stop", {});
    toast("Automatik gestoppt. Spotify spielt einfach weiter.");
    refresh();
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

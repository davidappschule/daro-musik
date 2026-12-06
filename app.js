// Gäste-Seite: Vorschläge beim Tippen, wünschen, abstimmen, Liste live

// ---------- Kleine Helfer für den Speicher im Browser ----------
function readStore(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch (e) {
    return fallback;
  }
}
function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

// Jedes Handy bekommt eine feste, zufällige Kennung
function deviceId() {
  let id = readStore("daroDevice", null);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9-]/g, "");
    writeStore("daroDevice", id);
  }
  return id;
}
const DEVICE = deviceId();

let myWishes = readStore("daroWishes", []); // eigene Wunsch-IDs
let myVotes = readStore("daroVotes", {});   // Wunsch-ID -> 1 / -1

const $ = (id) => document.getElementById(id);
let state = null;

async function api(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: { "Content-Type": "application/json", "X-Device-Id": DEVICE, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Das hat nicht geklappt. Bitte nochmal versuchen.");
  return data;
}

let toastTimer = null;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 4000);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function cover(track, cls) {
  if (track.image) {
    const img = el("img", cls);
    img.src = track.image;
    img.alt = "";
    img.loading = "lazy";
    return img;
  }
  return el("div", cls);
}

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(path) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", path);
  svg.appendChild(p);
  return svg;
}
const ICON_UP = "M6 15l6-6 6 6";
const ICON_DOWN = "M6 9l6 6 6-6";
const ICON_PLUS = "M12 5v14M5 12h14";
const ICON_CHECK = "M5 12.5l4.5 4.5L19 7.5";

function spotifyLink(track) {
  const a = el("a", "sp", "Auf Spotify ansehen");
  a.href = "https://open.spotify.com/track/" + encodeURIComponent(track.id);
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function info(track, tagText, tagSoft) {
  const box = el("div", "info");
  box.append(el("div", "t", track.title), el("div", "a", track.artist));
  if (tagText) box.appendChild(el("span", "tag" + (tagSoft ? " soft" : ""), tagText));
  const sp = spotifyLink(track);
  sp.style.display = "block";
  box.appendChild(sp);
  return box;
}

// ---------- Läuft gerade ----------
function renderNow() {
  const box = $("now");
  box.replaceChildren();
  if (!state || !state.now || !state.now.track) {
    box.appendChild(el("p", "idle", "Gleich geht es los."));
    return;
  }
  const t = state.now.track;
  const wrap = el("div", "nowplaying");
  wrap.appendChild(cover(t, "cover"));
  const txt = el("div");
  txt.append(
    el("div", "label", state.now.isPlaying ? "Läuft gerade" : "Pausiert"),
    el("div", "title", t.title),
    el("div", "artist", t.artist),
    spotifyLink(t)
  );
  wrap.appendChild(txt);
  box.appendChild(wrap);
}

// ---------- Lief gerade ----------
function renderHistory() {
  const list = $("history");
  const items = (state && state.history) || [];
  $("historyBox").classList.toggle("hidden", !items.length);
  list.replaceChildren();
  for (const t of items) {
    const li = el("li", "row nopos");
    li.append(cover(t, "cover"), info(t));
    li.appendChild(el("div"));
    list.appendChild(li);
  }
}

// ---------- Warteliste ----------
function renderQueue() {
  const list = $("queue");
  list.replaceChildren();
  if (!state) return;
  const mine = new Set(myWishes);

  if (state.upNext) {
    const li = el("li", "row nopos");
    li.append(cover(state.upNext.track, "cover"), info(state.upNext.track, "Kommt gleich"));
    li.appendChild(el("div"));
    list.appendChild(li);
  }

  state.queue.forEach((w, i) => {
    const li = el("li", "row");
    li.appendChild(el("div", "pos", String(i + 1)));
    li.appendChild(cover(w.track, "cover"));
    li.appendChild(info(w.track, mine.has(w.wishId) ? "Ihr Wunsch" : null, true));
    li.appendChild(voteBox(w));
    list.appendChild(li);
  });

  if (!state.upNext && !state.queue.length) {
    list.appendChild(el("li", "empty", "Noch keine Wünsche."));
  }
}

function voteBox(w) {
  const box = el("div", "vote");
  const mineVote = myVotes[w.wishId] || 0;
  const up = el("button", "up" + (mineVote === 1 ? " on" : ""));
  up.appendChild(icon(ICON_UP));
  up.setAttribute("aria-label", "Voten für " + w.track.title);
  up.setAttribute("aria-pressed", mineVote === 1 ? "true" : "false");
  const down = el("button", "down" + (mineVote === -1 ? " on" : ""));
  down.appendChild(icon(ICON_DOWN));
  down.setAttribute("aria-label", "Gegen " + w.track.title + " voten");
  down.setAttribute("aria-pressed", mineVote === -1 ? "true" : "false");
  up.addEventListener("click", () => sendVote(w, mineVote === 1 ? 0 : 1));
  down.addEventListener("click", () => sendVote(w, mineVote === -1 ? 0 : -1));
  box.append(up, el("div", "n", String(w.score)), down);
  return box;
}

async function sendVote(w, value) {
  const before = myVotes[w.wishId] || 0;
  // sofort anzeigen, dann senden
  if (value === 0) delete myVotes[w.wishId];
  else myVotes[w.wishId] = value;
  w.score += value - before;
  renderQueue();
  try {
    const r = await api("/api/vote", { method: "POST", body: JSON.stringify({ wishId: w.wishId, value }) });
    writeStore("daroVotes", myVotes);
    if (r.kicked) toast(r.message);
  } catch (e) {
    if (before === 0) delete myVotes[w.wishId];
    else myVotes[w.wishId] = before;
    toast(e.message);
    loadOnce();
  }
}

// ---------- Suche mit Vorschlägen beim Tippen ----------
let lastResults = [];
let searchTimer = null;
let searchSeq = 0;

async function runSearch(q) {
  const seq = ++searchSeq;
  try {
    const { results } = await api("/api/search?q=" + encodeURIComponent(q));
    if (seq !== searchSeq) return; // eine neuere Suche läuft schon
    lastResults = results;
    renderResults(results.length ? null : "Nichts gefunden.");
  } catch (e) {
    if (seq === searchSeq) toast(e.message);
  }
}

function clearResults() {
  lastResults = [];
  $("results").replaceChildren();
  $("results").classList.add("hidden");
}

function addButton(path) {
  const b = el("button", "add");
  b.appendChild(icon(path));
  return b;
}

function renderResults(emptyText) {
  const list = $("results");
  list.replaceChildren();
  list.classList.remove("hidden");
  if (emptyText) {
    list.appendChild(el("li", "empty", emptyText));
    return;
  }
  const onList = new Set((state ? state.queue : []).map((w) => w.track.id));
  if (state && state.upNext) onList.add(state.upNext.track.id);
  for (const t of lastResults) {
    const li = el("li", "result");
    const box = el("div", "info");
    box.append(el("div", "t", t.title), el("div", "a", t.artist), spotifyLink(t));
    const b = addButton(onList.has(t.id) ? ICON_UP : ICON_PLUS);
    b.setAttribute("aria-label", (onList.has(t.id) ? "Voten für " : "Wünschen: ") + t.title);
    b.addEventListener("click", () => wish(t, b));
    li.append(cover(t, "cover"), box, b);
    list.appendChild(li);
  }
}

async function wish(track, btn) {
  btn.disabled = true;
  try {
    const r = await api("/api/wish", { method: "POST", body: JSON.stringify({ trackId: track.id }) });
    if (r.wishId && r.vote) {
      myVotes[r.wishId] = r.vote;
      writeStore("daroVotes", myVotes);
    }
    if (r.ok && !r.upvoted) {
      myWishes.push(r.wishId);
      myWishes = myWishes.slice(-50);
      writeStore("daroWishes", myWishes);
    }
    btn.replaceChildren(icon(ICON_CHECK));
    btn.classList.add("done");
    toast(r.message);
    renderQueue();
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}

$("q").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("q").value.trim();
  if (q.length < 2) {
    clearResults();
    return;
  }
  searchTimer = setTimeout(() => runSearch(q), 300);
});

$("searchForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  clearTimeout(searchTimer);
  const q = $("q").value.trim();
  if (q.length < 2) return;
  $("q").blur(); // Tastatur zuklappen, Treffer sichtbar machen
  runSearch(q);
});

// ---------- Live-Verbindung ----------
// Hinweis unten, wenn der eigene Wunsch gleich kommt oder gerade läuft
function renderMine() {
  const bar = $("mine");
  const mine = new Set(myWishes);
  let text = null;
  let track = null;
  if (state && state.now && state.now.wishId && mine.has(state.now.wishId)) {
    text = "Ihr Wunsch läuft jetzt";
    track = state.now.track;
  } else if (state && state.upNext && mine.has(state.upNext.wishId)) {
    text = "Ihr Wunsch kommt als Nächstes";
    track = state.upNext.track;
  }
  document.body.classList.toggle("has-mine", !!text);
  bar.classList.toggle("hidden", !text);
  if (!text) return;
  const inner = el("div", "inner");
  if (track.image) {
    const img = el("img");
    img.src = track.image;
    img.alt = "";
    inner.appendChild(img);
  }
  const txt = el("div", "txt");
  txt.append(el("div", null, text), el("div", null, track.title + ", " + track.artist));
  inner.appendChild(txt);
  bar.replaceChildren(inner);
}

function apply(newState) {
  state = newState;
  const ev = $("eventName");
  ev.textContent = state.eventName || "";
  ev.classList.toggle("hidden", !state.eventName);
  // Geschlossen: Hinweis zeigen und Suche ausblenden
  const closed = !state.open || state.wishesClosed;
  $("closed").classList.toggle("hidden", !closed);
  $("closed").querySelector(".wrap").textContent = state.wishesClosed
    ? "Die Musikwünsche sind gerade geschlossen. Abstimmen geht weiterhin."
    : "Die Musikwünsche sind gerade geschlossen.";
  $("searchBox").classList.toggle("hidden", closed);
  if (closed) clearResults();
  renderHistory();
  // Stimmen zu Wünschen, die es nicht mehr gibt, vergessen
  const ids = new Set(state.queue.map((w) => w.wishId));
  for (const id of Object.keys(myVotes)) if (!ids.has(id)) delete myVotes[id];
  writeStore("daroVotes", myVotes);
  renderNow();
  renderQueue();
  renderMine();
}

let ws = null;
let pollTimer = null;
function connect() {
  if (ws && ws.readyState <= 1) return;
  try {
    ws = new WebSocket(API_BASE.replace(/^http/, "ws") + "/api/live");
  } catch (e) {
    startPolling();
    return;
  }
  ws.onmessage = (ev) => {
    if (ev.data === "pong") return;
    try { apply(JSON.parse(ev.data)); } catch (e) {}
  };
  ws.onopen = () => stopPolling();
  ws.onclose = () => {
    ws = null;
    startPolling();
    if (document.visibilityState === "visible") setTimeout(connect, 5000);
  };
}
async function loadOnce() {
  try { apply(await api("/api/state")); } catch (e) {}
}
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible") loadOnce();
  }, 30000);
}
function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    loadOnce();
    connect();
  }
});
setInterval(() => {
  if (ws && ws.readyState === 1) ws.send("ping");
}, 50000);

// VIP-Link: musik.darovt.de/?vip=CODE
(async () => {
  const code = new URLSearchParams(location.search).get("vip");
  if (!code) return;
  history.replaceState(null, "", location.pathname);
  try {
    const r = await api("/api/vip", { method: "POST", body: JSON.stringify({ code }) });
    toast(r.message);
  } catch (e) {
    toast(e.message);
  }
})();

loadOnce();
connect();

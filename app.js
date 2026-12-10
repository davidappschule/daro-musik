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
    img.decoding = "async";
    return img;
  }
  return el("div", cls);
}

// Cover ist gleichzeitig der Link zum Song bei Spotify (so verlangt es Spotify)
function coverLink(track, cls) {
  const a = el("a", "coverlink");
  a.href = "https://open.spotify.com/track/" + encodeURIComponent(track.id);
  a.target = "_blank";
  a.rel = "noopener";
  a.setAttribute("aria-label", track.title + " auf Spotify öffnen");
  a.appendChild(cover(track, cls));
  return a;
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
  return box;
}

function mmss(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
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
  wrap.appendChild(coverLink(t, "cover"));
  const txt = el("div", "nowtext");
  txt.append(
    el("div", "label", state.now.isPlaying ? "Läuft gerade" : "Pausiert"),
    el("div", "title", t.title),
    el("div", "artist", t.artist),
    spotifyLink(t)
  );
  wrap.appendChild(txt);
  box.appendChild(wrap);
  box.appendChild(progressBar());
  tickProgress();
}

// Fortschrittsbalken: läuft im Handy selbst weiter, ohne den Server zu fragen
let nowClock = null; // { progressMs, receivedAt, durationMs, playing }
function progressBar() {
  const bar = el("div", "progress");
  const track = el("div", "bar");
  track.appendChild(el("div", "fill"));
  bar.append(el("span", "t0", ""), track, el("span", "t1", ""));
  return bar;
}
function tickProgress() {
  const bar = document.querySelector("#now .progress");
  if (!bar || !nowClock) return;
  let p = nowClock.progressMs + (nowClock.playing ? Date.now() - nowClock.receivedAt : 0);
  p = Math.min(p, nowClock.durationMs);
  bar.querySelector(".fill").style.width = (nowClock.durationMs ? (100 * p) / nowClock.durationMs : 0) + "%";
  bar.querySelector(".t0").textContent = mmss(p);
  bar.querySelector(".t1").textContent = "-" + mmss(nowClock.durationMs - p);
}
setInterval(tickProgress, 1000);

// ---------- Lief gerade ----------
let historyKey = "";
function renderHistory() {
  const list = $("history");
  const items = (state && state.history) || [];
  const key = items.map((t) => t.id).join();
  if (key === historyKey) return;
  historyKey = key;
  $("historyBox").classList.toggle("hidden", !items.length);
  list.replaceChildren();
  for (const t of items) {
    const li = el("li", "row nopos");
    li.append(coverLink(t, "cover"), info(t));
    li.appendChild(el("div"));
    list.appendChild(li);
  }
}

// ---------- Warteliste ----------
// Nur neu zeichnen, wenn sich wirklich etwas geändert hat. So gehen keine Fingertipps verloren.
let queueKey = "";
function renderQueue(force) {
  const list = $("queue");
  if (!state) return;
  const key = JSON.stringify([state.upNext && state.upNext.wishId, state.queue.map((w) => [w.wishId, w.score, myVotes[w.wishId] || 0]), state.queueTotal, myWishes.length]);
  if (!force && key === queueKey) return;
  queueKey = key;
  list.replaceChildren();
  const mine = new Set(myWishes);
  const total = state.queueTotal || state.queue.length;
  $("queueCount").textContent = total ? (total === 1 ? "1 Wunsch" : total + " Wünsche") : "";

  if (state.upNext) {
    const li = el("li", "row nopos soon");
    li.append(coverLink(state.upNext.track, "cover"), info(state.upNext.track, "Kommt gleich"));
    li.appendChild(el("div"));
    list.appendChild(li);
  }

  state.queue.forEach((w, i) => {
    const li = el("li", "row" + (mine.has(w.wishId) ? " own" : ""));
    li.appendChild(el("div", "pos", String(i + 1)));
    li.appendChild(coverLink(w.track, "cover"));
    li.appendChild(info(w.track, mine.has(w.wishId) ? "Ihr Wunsch" : null, true));
    li.appendChild(voteBox(w));
    list.appendChild(li);
  });

  if (total > state.queue.length) {
    list.appendChild(el("li", "more", "und " + (total - state.queue.length) + " weitere"));
  }

  if (!state.upNext && !state.queue.length) {
    list.appendChild(el("li", "empty", "Noch keine Wünsche. Suchen Sie oben einen Song aus."));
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
  const n = el("div", "n" + (w.score > 0 ? " plus" : w.score < 0 ? " minus" : ""), String(w.score));
  n.setAttribute("aria-label", w.score + " Stimmen");
  box.append(up, n, down);
  return box;
}

async function sendVote(w, value) {
  const before = myVotes[w.wishId] || 0;
  // sofort anzeigen, dann senden
  if (value === 0) delete myVotes[w.wishId];
  else myVotes[w.wishId] = value;
  w.score += value - before;
  renderQueue(true);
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
  for (const t of lastResults) {
    const st = resultStatus(t);
    const li = el("li", "result" + (st.blocked ? " blocked" : ""));
    const box = el("div", "info");
    box.append(el("div", "t", t.title), el("div", "a", t.artist));
    if (st.text) box.appendChild(el("div", "state", st.text));
    let b;
    if (st.blocked) {
      b = el("div", "add off");
      b.appendChild(icon(ICON_CHECK));
      b.setAttribute("aria-hidden", "true");
    } else {
      b = addButton(st.vote ? ICON_UP : ICON_PLUS);
      if (st.vote) b.classList.add("upvote");
      b.setAttribute("aria-label", (st.vote ? "Voten für " : "Wünschen: ") + t.title);
      b.addEventListener("click", () => wish(t, b));
    }
    li.append(coverLink(t, "cover"), box, b);
    list.appendChild(li);
  }
}

// Was ist mit diesem Treffer gerade los? Die Liste auf dem Handy ist aktueller als das Suchergebnis.
function resultStatus(t) {
  const sameSong = (a) => a && a.id === t.id;
  if (state && state.now && sameSong(state.now.track)) return { text: "Läuft gerade", blocked: true };
  if (state && state.upNext && sameSong(state.upNext.track)) return { text: "Kommt gleich", blocked: true };
  const w = state && state.queue.find((x) => sameSong(x.track));
  if (w || t.status === "queued") {
    const wid = w ? w.wishId : t.wishId;
    if (myWishes.includes(wid)) return { text: "Ihr Wunsch ist auf der Liste", blocked: true };
    const voted = myVotes[wid] === 1;
    return voted ? { text: "Schon auf der Liste, Sie haben gevotet", blocked: true } : { text: "Schon auf der Liste", vote: true };
  }
  if (t.status === "playing") return { text: "Läuft gerade", blocked: true };
  if (t.status === "next") return { text: "Kommt gleich", blocked: true };
  if (t.status === "played") return { text: "Lief gerade, wieder in " + t.minutes + " Min.", blocked: true };
  return {};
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
    // Treffer merken, damit er nicht wieder ein Plus bekommt
    if (r.wishId) {
      track.status = "queued";
      track.wishId = r.wishId;
    }
    btn.replaceChildren(icon(ICON_CHECK));
    btn.classList.add("done");
    toast(r.message);
    renderQueue(true);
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
  // Stimmen zu Wünschen, die es nicht mehr gibt, vergessen (nur wenn wir die ganze Liste kennen)
  if (!state.queueTotal || state.queueTotal === state.queue.length) {
    const ids = new Set(state.queue.map((w) => w.wishId));
    for (const id of Object.keys(myVotes)) if (!ids.has(id)) delete myVotes[id];
    writeStore("daroVotes", myVotes);
  }
  nowClock = state.now
    ? { progressMs: state.now.progressMs || 0, receivedAt: Date.now(), durationMs: state.now.track.durationMs || 0, playing: state.now.isPlaying }
    : null;
  const nowKey = JSON.stringify(state.now && [state.now.track.id, state.now.isPlaying]);
  if (nowKey !== lastNowKey) {
    lastNowKey = nowKey;
    renderNow();
  } else tickProgress();
  renderQueue();
  renderMine();
  // Offene Suchergebnisse an den neuen Stand anpassen (z. B. Plus wird zu Voten)
  if (lastResults.length && !$("results").classList.contains("hidden") && !document.querySelector("#results .add:disabled")) renderResults();
}
let lastNowKey = "";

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

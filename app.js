// Gäste-Seite: suchen, wünschen, Liste live anzeigen

// Jedes Handy bekommt eine feste Kennung (bleibt auch nach Neuladen gleich)
function deviceId() {
  let id = null;
  try { id = localStorage.getItem("daroDevice"); } catch (e) {}
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9-]/g, "");
    try { localStorage.setItem("daroDevice", id); } catch (e) {}
  }
  return id;
}
const DEVICE = deviceId();

// Eigene Wünsche merken, damit sie markiert werden können
function myWishes() {
  try { return JSON.parse(localStorage.getItem("daroWishes") || "[]"); } catch (e) { return []; }
}
function rememberWish(id) {
  const list = myWishes();
  list.push(id);
  try { localStorage.setItem("daroWishes", JSON.stringify(list.slice(-50))); } catch (e) {}
}

const $ = (id) => document.getElementById(id);
let state = null;

async function api(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: { "Content-Type": "application/json", "X-Device-Id": DEVICE, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Da ging etwas schief. Bitte nochmal versuchen.");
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

// Eine Song-Zeile bauen (nur textContent, damit nichts Fremdes ausgeführt wird)
function songRow(track, opts = {}) {
  const row = document.createElement("div");
  row.className = "song" + (opts.now ? " now" : "") + (opts.button ? " result" : "");
  if (opts.pos) {
    const pos = document.createElement("div");
    pos.className = "pos";
    pos.textContent = opts.pos;
    row.appendChild(pos);
  }
  if (track.image) {
    const img = document.createElement("img");
    img.src = track.image;
    img.alt = "";
    img.loading = "lazy";
    row.appendChild(img);
  } else {
    const ph = document.createElement("div");
    ph.className = "noimg";
    row.appendChild(ph);
  }
  const info = document.createElement("div");
  info.className = "info";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = track.title;
  const artist = document.createElement("div");
  artist.className = "artist";
  artist.textContent = track.artist;
  info.append(title, artist);
  // Spotify verlangt einen Link zurück zum Song
  const sp = document.createElement("a");
  sp.className = "splink";
  sp.href = "https://open.spotify.com/track/" + encodeURIComponent(track.id);
  sp.target = "_blank";
  sp.rel = "noopener";
  sp.textContent = "Auf Spotify ansehen";
  info.appendChild(sp);
  if (opts.badge) {
    const b = document.createElement("span");
    b.className = "badge";
    b.textContent = opts.badge;
    info.appendChild(b);
  }
  row.appendChild(info);
  if (opts.button) row.appendChild(opts.button);
  return row;
}

function render() {
  if (!state) return;
  $("closed").classList.toggle("hidden", state.open);

  const nowBox = $("now");
  nowBox.replaceChildren();
  if (state.now && state.now.track) {
    nowBox.appendChild(songRow(state.now.track, { now: true }));
  } else {
    nowBox.innerHTML = '<div class="empty">Gerade läuft nichts.</div>';
  }

  const mine = new Set(myWishes());
  const qBox = $("queue");
  qBox.replaceChildren();
  const items = [];
  if (state.upNext) items.push({ ...state.upNext, next: true });
  for (const w of state.queue) items.push(w);
  if (!items.length) {
    qBox.innerHTML = '<div class="empty">Noch keine Wünsche. Fang doch an!</div>';
  }
  items.forEach((w, i) => {
    let badge = null;
    if (mine.has(w.wishId)) badge = "Von diesem Handy";
    if (w.next) badge = badge ? "Kommt gleich · " + badge : "Kommt gleich";
    qBox.appendChild(songRow(w.track, { pos: String(i + 1), badge }));
  });
  markResults();
}

// In den Suchergebnissen zeigen, was schon auf der Liste ist
function markResults() {
  if (!state) return;
  const onList = new Set(state.queue.map((w) => w.track.id));
  if (state.upNext) onList.add(state.upNext.track.id);
  document.querySelectorAll("#results button[data-id]").forEach((btn) => {
    if (btn.dataset.done) return;
    if (onList.has(btn.dataset.id)) {
      btn.textContent = "Auf der Liste";
      btn.disabled = true;
    }
  });
}

async function wish(track, btn) {
  btn.disabled = true;
  btn.textContent = "…";
  try {
    const r = await api("/api/wish", { method: "POST", body: JSON.stringify({ trackId: track.id }) });
    if (r.ok) {
      rememberWish(r.wishId);
      btn.textContent = "✓ Gewünscht";
      btn.dataset.done = "1";
    } else {
      btn.textContent = "Auf der Liste";
    }
    toast(r.message);
    render();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Wünschen";
    toast(e.message);
  }
}

$("searchForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const q = $("q").value.trim();
  if (q.length < 2) {
    toast("Bitte mindestens 2 Buchstaben eingeben.");
    return;
  }
  $("q").blur(); // Tastatur zuklappen
  const btn = $("searchBtn");
  btn.disabled = true;
  btn.textContent = "Suche läuft …";
  try {
    const { results } = await api("/api/search?q=" + encodeURIComponent(q));
    const box = $("results");
    box.replaceChildren();
    $("resultsBox").classList.remove("hidden");
    if (!results.length) {
      box.innerHTML = '<div class="empty">Nichts gefunden. Vielleicht anders schreiben?</div>';
    }
    for (const t of results) {
      const b = document.createElement("button");
      b.textContent = "Wünschen";
      b.dataset.id = t.id;
      b.addEventListener("click", () => wish(t, b));
      box.appendChild(songRow(t, { button: b }));
    }
    markResults();
    $("resultsBox").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Suchen";
  }
});

// Live-Verbindung: die Liste aktualisiert sich von selbst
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
    try {
      state = JSON.parse(ev.data);
      render();
    } catch (e) {}
  };
  ws.onopen = () => stopPolling();
  ws.onclose = () => {
    ws = null;
    startPolling();
    if (document.visibilityState === "visible") setTimeout(connect, 5000);
  };
}
async function loadOnce() {
  try {
    state = await api("/api/state");
    render();
  } catch (e) {}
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
// Handy wieder entsperrt: sofort neu verbinden
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    loadOnce();
    connect();
  }
});
setInterval(() => {
  if (ws && ws.readyState === 1) ws.send("ping");
}, 50000);

loadOnce();
connect();

// DaRo VT Musikwünsche, Backend Stufe 1
// Gäste suchen Songs und setzen sie auf die Warteliste.
// Kurz vor Ende des laufenden Songs gibt das Backend den ältesten Wunsch an Spotify.
// Ist die Liste leer, läuft einfach die Ersatz-Playlist weiter.

import { DurableObject } from "cloudflare:workers";

// ---------- Einstellungen ----------
const MAX_OPEN_WISHES = 5;          // offene Wünsche pro Handy
const WISH_PAUSE_MS = 2 * 60 * 1000; // Pause zwischen zwei Wünschen
const LEAD_MS = 20 * 1000;           // so lange vor Songende wird der nächste Wunsch an Spotify gegeben
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const SEARCH_LIMIT_PER_5MIN = 25;    // Suchen pro Handy in 5 Minuten (schont das Spotify-Kontingent)
const SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Password, X-Device-Id",
  "Access-Control-Max-Age": "86400",
};

// Fehler, deren Text der Gast oder Admin sehen darf
class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

// ---------- Einstieg: alles geht an die eine Party ----------
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const stub = env.PARTY.get(env.PARTY.idFromName("party"));
    const res = await stub.fetch(request);
    if (res.status === 101) return res; // Live-Verbindung nicht anfassen
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
};

// Spotify-Song in eine kleine, einheitliche Form bringen
function toTrack(item) {
  const imgs = (item.album && item.album.images) || [];
  // mittelgroßes Bild nehmen, wenn vorhanden
  const img = imgs.find((i) => i.width && i.width <= 320) || imgs[imgs.length - 1] || imgs[0];
  return {
    id: item.id,
    uri: item.uri,
    title: item.name,
    artist: (item.artists || []).map((a) => a.name).join(", "),
    image: img ? img.url : null,
    durationMs: item.duration_ms,
  };
}

function playlistUriFrom(text) {
  const t = String(text || "").trim();
  let m = t.match(/playlist[/:]([A-Za-z0-9]{10,40})/);
  if (m) return "spotify:playlist:" + m[1];
  m = t.match(/^([A-Za-z0-9]{22})$/);
  if (m) return "spotify:playlist:" + m[1];
  return null;
}

function validDeviceId(id) {
  return typeof id === "string" && /^[A-Za-z0-9-]{10,64}$/.test(id);
}

// ---------- Die Party (ein Durable Object = ein gemeinsamer Speicher) ----------
export class Party extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.searchCache = new Map(); // Suchbegriff -> { at, results }
    this.trackCache = new Map();  // Song-ID -> Song
    this.searchCount = new Map(); // Handy -> [Zeitpunkte]
  }

  async load(key, fallback) {
    const v = await this.ctx.storage.get(key);
    return v === undefined ? fallback : v;
  }
  save(key, value) {
    return this.ctx.storage.put(key, value);
  }

  // ---------- Anfragen verteilen ----------
  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p === "/api/live") return this.live(request);
      if (p === "/api/state" && request.method === "GET") return json(await this.publicState());
      if (p === "/api/search" && request.method === "GET") return json(await this.search(url, request));
      if (p === "/api/wish" && request.method === "POST") return json(await this.wish(request));
      if (p === "/callback") return this.callback(url);

      if (p.startsWith("/api/admin/")) {
        await this.checkAdmin(request);
        const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
        if (p === "/api/admin/status") return json(await this.adminStatus());
        if (p === "/api/admin/spotify-login") return json(await this.spotifyLoginUrl(url));
        if (p === "/api/admin/settings") return json(await this.saveSettings(body));
        if (p === "/api/admin/start") return json(await this.start());
        if (p === "/api/admin/stop") return json(await this.stop());
      }
      if (p === "/") return new Response("DaRo VT Musikwünsche Backend läuft.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      return json({ error: "Nicht gefunden" }, 404);
    } catch (e) {
      if (e instanceof UserError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Interner Fehler: " + e.message }, 500);
    }
  }

  // ---------- Admin ----------
  async checkAdmin(request) {
    const pw = request.headers.get("X-Admin-Password") || "";
    const real = this.env.ADMIN_PASSWORD || "";
    let same = pw.length === real.length && real.length > 0;
    for (let i = 0; i < Math.min(pw.length, real.length); i++) if (pw[i] !== real[i]) same = false;
    if (!same) {
      await new Promise((r) => setTimeout(r, 700)); // Raten bremsen
      throw new UserError("Falsches Passwort", 401);
    }
  }

  async adminStatus() {
    const settings = await this.load("settings", {});
    const sp = await this.load("spotify", null);
    return {
      spotifyConnected: !!(sp && sp.refreshToken),
      fallbackUri: settings.fallbackUri || "",
      fallbackName: settings.fallbackName || "",
      running: !!settings.running,
      lastError: await this.load("lastError", null),
      state: await this.publicState(),
    };
  }

  async saveSettings(body) {
    const settings = await this.load("settings", {});
    if (body.fallback !== undefined) {
      const uri = playlistUriFrom(body.fallback);
      if (!uri) throw new UserError("Das sieht nicht nach einem Spotify-Playlist-Link aus.");
      settings.fallbackUri = uri;
      settings.fallbackName = "";
      try {
        const pl = await this.spotify("GET", `/playlists/${uri.split(":")[2]}?fields=name`);
        if (pl && pl.name) settings.fallbackName = pl.name;
      } catch (e) {
        // Name ist nur Deko, Fehler hier ignorieren
      }
    }
    await this.save("settings", settings);
    return { ok: true, fallbackUri: settings.fallbackUri, fallbackName: settings.fallbackName };
  }

  async start() {
    const settings = await this.load("settings", {});
    if (!settings.fallbackUri) throw new UserError("Bitte zuerst eine Ersatz-Playlist speichern.");
    const devices = (await this.spotify("GET", "/me/player/devices")) || { devices: [] };
    const list = devices.devices || [];
    const dev = list.find((d) => d.is_active) || list[0];
    if (!dev) {
      throw new UserError("Kein Spotify-Gerät gefunden. Öffne Spotify auf dem Tablet, spiel kurz irgendeinen Song an und versuch es nochmal.");
    }
    await this.spotify("PUT", `/me/player/play?device_id=${encodeURIComponent(dev.id)}`, { context_uri: settings.fallbackUri });
    try {
      await this.spotify("PUT", `/me/player/shuffle?state=true&device_id=${encodeURIComponent(dev.id)}`);
    } catch (e) {
      // Zufallswiedergabe ist nett, aber nicht wichtig
    }
    settings.running = true;
    await this.save("settings", settings);
    await this.save("lastError", null);
    await this.ctx.storage.setAlarm(Date.now() + 2000);
    await this.broadcast();
    return { ok: true, device: dev.name };
  }

  async stop() {
    const settings = await this.load("settings", {});
    settings.running = false;
    await this.save("settings", settings);
    await this.ctx.storage.deleteAlarm();
    await this.broadcast();
    return { ok: true };
  }

  // ---------- Spotify-Login (nur für dich als Host) ----------
  async spotifyLoginUrl(url) {
    if (!this.env.SPOTIFY_CLIENT_ID) throw new UserError("SPOTIFY_CLIENT_ID fehlt im Backend.");
    const state = crypto.randomUUID();
    await this.save("oauthState", { state, at: Date.now() });
    const q = new URLSearchParams({
      response_type: "code",
      client_id: this.env.SPOTIFY_CLIENT_ID,
      scope: SCOPES,
      redirect_uri: url.origin + "/callback",
      state,
    });
    return { url: `${this.env.SPOTIFY_ACCOUNTS}/authorize?${q}` };
  }

  async callback(url) {
    const back = (this.env.SITE_URL || "") + "/admin.html";
    const saved = await this.load("oauthState", null);
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (!saved || saved.state !== state || Date.now() - saved.at > 15 * 60 * 1000 || !code) {
      return Response.redirect(back + "?spotify=fehler", 302);
    }
    await this.save("oauthState", null);
    const res = await fetch(`${this.env.SPOTIFY_ACCOUNTS}/api/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${this.env.SPOTIFY_CLIENT_ID}:${this.env.SPOTIFY_CLIENT_SECRET}`),
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: url.origin + "/callback" }),
    });
    if (!res.ok) {
      console.error("Token-Tausch fehlgeschlagen", res.status, await res.text());
      return Response.redirect(back + "?spotify=fehler", 302);
    }
    const data = await res.json();
    await this.save("spotify", {
      refreshToken: data.refresh_token,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    });
    return Response.redirect(back + "?spotify=ok", 302);
  }

  async token() {
    const sp = await this.load("spotify", null);
    if (!sp || !sp.refreshToken) throw new UserError("Spotify ist noch nicht verbunden.", 503);
    if (sp.accessToken && sp.expiresAt > Date.now() + 60 * 1000) return sp.accessToken;
    const res = await fetch(`${this.env.SPOTIFY_ACCOUNTS}/api/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${this.env.SPOTIFY_CLIENT_ID}:${this.env.SPOTIFY_CLIENT_SECRET}`),
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: sp.refreshToken }),
    });
    if (!res.ok) {
      const txt = await res.text();
      if (res.status === 400) {
        // Zugang wurde entzogen, neu verbinden nötig
        await this.save("spotify", null);
        throw new UserError("Spotify-Verbindung abgelaufen. Bitte im Admin-Bereich neu verbinden.", 503);
      }
      throw new Error("Token erneuern fehlgeschlagen: " + res.status + " " + txt);
    }
    const data = await res.json();
    sp.accessToken = data.access_token;
    sp.expiresAt = Date.now() + data.expires_in * 1000;
    if (data.refresh_token) sp.refreshToken = data.refresh_token;
    await this.save("spotify", sp);
    return sp.accessToken;
  }

  async spotify(method, path, body) {
    const t = await this.token();
    const res = await fetch(this.env.SPOTIFY_API + path, {
      method,
      headers: Object.assign({ Authorization: `Bearer ${t}` }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = null;
    }
    if (res.status === 429) throw new UserError("Spotify bremst gerade. Bitte kurz warten.", 503);
    if (res.status === 404 && path.startsWith("/me/player")) {
      throw new UserError("Kein aktives Spotify-Gerät. Ist Spotify auf dem Tablet offen?", 503);
    }
    if (!res.ok) {
      const msg = (data && data.error && (data.error.message || data.error)) || text;
      throw new UserError(`Spotify meldet Fehler ${res.status}: ${msg}`, 502);
    }
    return data;
  }

  // ---------- Gäste: Suche ----------
  async search(url, request) {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
    if (q.length < 2) throw new UserError("Bitte mindestens 2 Buchstaben eingeben.");
    const device = request.headers.get("X-Device-Id");
    if (validDeviceId(device)) {
      const now = Date.now();
      const times = (this.searchCount.get(device) || []).filter((t) => now - t < 5 * 60 * 1000);
      if (times.length >= SEARCH_LIMIT_PER_5MIN) throw new UserError("Bitte einen Moment warten und dann nochmal suchen.", 429);
      times.push(now);
      this.searchCount.set(device, times);
    }
    const key = q.toLowerCase();
    const hit = this.searchCache.get(key);
    if (hit && Date.now() - hit.at < SEARCH_CACHE_MS) return { results: hit.results };
    const params = new URLSearchParams({ q, type: "track", limit: "10", market: "from_token" });
    const data = await this.spotify("GET", `/search?${params}`);
    const results = ((data && data.tracks && data.tracks.items) || []).filter(Boolean).map(toTrack);
    for (const t of results) this.trackCache.set(t.id, t);
    this.searchCache.set(key, { at: Date.now(), results });
    if (this.searchCache.size > 300) this.searchCache.delete(this.searchCache.keys().next().value);
    return { results };
  }

  // ---------- Gäste: Wunsch ----------
  async wish(request) {
    const device = request.headers.get("X-Device-Id");
    if (!validDeviceId(device)) throw new UserError("Bitte die Seite neu laden.");
    const body = await request.json().catch(() => ({}));
    const id = String(body.trackId || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new UserError("Unbekannter Song.");

    const queue = await this.load("queue", []);
    const upNext = await this.load("upNext", null);
    const now = await this.load("now", null);

    // Steht schon drauf? (in Stufe 2 zählt das als Stimme)
    if (queue.some((w) => w.track.id === id) || (upNext && upNext.track.id === id)) {
      return { ok: false, already: true, message: "Steht schon auf der Liste." };
    }
    if (now && now.track && now.track.id === id && now.isPlaying) {
      return { ok: false, already: true, message: "Läuft gerade schon." };
    }

    const open = queue.filter((w) => w.device === device).length;
    if (open >= MAX_OPEN_WISHES) {
      throw new UserError(`Höchstens ${MAX_OPEN_WISHES} offene Wünsche pro Handy. Sobald einer gelaufen ist, geht wieder einer.`, 429);
    }
    const devices = await this.load("devices", {});
    const last = (devices[device] && devices[device].lastWishAt) || 0;
    const wait = last + WISH_PAUSE_MS - Date.now();
    if (wait > 0) {
      const s = Math.ceil(wait / 1000);
      const txt = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} Min.` : `${s} Sek.`;
      throw new UserError(`Bitte noch ${txt} warten, dann geht der nächste Wunsch.`, 429);
    }

    let track = this.trackCache.get(id);
    if (!track) {
      const item = await this.spotify("GET", `/tracks/${id}?market=from_token`);
      track = toTrack(item);
    }

    const entry = { wishId: crypto.randomUUID(), track, device, at: Date.now() };
    queue.push(entry);
    devices[device] = { lastWishAt: Date.now() };
    await this.save("queue", queue);
    await this.save("devices", devices);

    // Wenn das der erste Wunsch ist: Wecker rechtzeitig vor Songende stellen
    const settings = await this.load("settings", {});
    if (settings.running && queue.length === 1 && !upNext) {
      const endsAt = (now && now.endsAt) || 0;
      const when = Math.max(Date.now() + 500, endsAt - LEAD_MS - 2000);
      const current = await this.ctx.storage.getAlarm();
      if (!current || current > when) await this.ctx.storage.setAlarm(when);
    }
    await this.broadcast();
    return { ok: true, wishId: entry.wishId, message: "Auf der Liste!" };
  }

  // ---------- Was alle sehen dürfen (ohne Handy-Kennungen) ----------
  async publicState() {
    const settings = await this.load("settings", {});
    const sp = await this.load("spotify", null);
    const now = await this.load("now", null);
    const upNext = await this.load("upNext", null);
    const queue = await this.load("queue", []);
    return {
      open: !!(sp && sp.refreshToken),
      running: !!settings.running,
      now: now && now.track ? { track: now.track, isPlaying: now.isPlaying } : null,
      upNext: upNext ? { wishId: upNext.wishId, track: upNext.track } : null,
      queue: queue.map((w) => ({ wishId: w.wishId, track: w.track })),
    };
  }

  // ---------- Live-Verbindung zu allen Handys ----------
  async live(request) {
    if (request.headers.get("Upgrade") !== "websocket") return json({ error: "Nur WebSocket" }, 426);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].send(JSON.stringify(await this.publicState()));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async broadcast() {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const msg = JSON.stringify(await this.publicState());
    for (const ws of sockets) {
      try {
        ws.send(msg);
      } catch (e) {
        // Verbindung schon weg
      }
    }
  }

  async webSocketMessage(ws, message) {
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code, "tschüss");
    } catch (e) {
      // egal
    }
  }

  // ---------- Das Gehirn: läuft automatisch per Wecker ----------
  async alarm() {
    const settings = await this.load("settings", {});
    if (!settings.running) return;
    let next = 30000;
    try {
      next = await this.tick();
    } catch (e) {
      console.error("tick", e);
      await this.save("lastError", { at: Date.now(), message: e.message });
      next = 20000;
    }
    await this.ctx.storage.setAlarm(Date.now() + Math.max(1500, next));
  }

  // Schaut, was läuft, gibt rechtzeitig den nächsten Wunsch an Spotify
  // und sagt zurück, wann wieder geschaut werden soll.
  async tick() {
    const pb = await this.spotify("GET", "/me/player?additional_types=track");
    let upNext = await this.load("upNext", null);
    const queue = await this.load("queue", []);
    const before = JSON.stringify(await this.publicState());

    if (!pb || !pb.item) {
      await this.save("now", null);
      if (JSON.stringify(await this.publicState()) !== before) await this.broadcast();
      return 20000;
    }

    const item = pb.item;
    const remaining = Math.max(0, item.duration_ms - pb.progress_ms);
    await this.save("now", { track: toTrack(item), isPlaying: !!pb.is_playing, endsAt: Date.now() + remaining });

    // Der vorgemerkte Wunsch läuft jetzt: von "Als Nächstes" entfernen
    if (upNext && upNext.track.id === item.id) {
      upNext = null;
      await this.save("upNext", null);
    }
    // Hängt ein vorgemerkter Wunsch zu lange fest (z. B. von Hand übersprungen): aufräumen
    if (upNext && Date.now() - upNext.sentAt > upNext.track.durationMs + 5 * 60 * 1000) {
      upNext = null;
      await this.save("upNext", null);
    }

    let next;
    if (!pb.is_playing) {
      next = 15000;
    } else if (queue.length && !upNext && remaining <= LEAD_MS) {
      const w = queue.shift();
      await this.spotify("POST", `/me/player/queue?uri=${encodeURIComponent(w.track.uri)}`);
      upNext = { wishId: w.wishId, track: w.track, sentAt: Date.now() };
      await this.save("upNext", upNext);
      await this.save("queue", queue);
      next = remaining + 3000; // schauen, ob er dann wirklich läuft
    } else if (queue.length && !upNext) {
      next = Math.min(remaining - LEAD_MS, 60000);
    } else {
      next = Math.min(remaining + 2000, 60000); // beim Songwechsel die Anzeige aktualisieren
    }

    if (JSON.stringify(await this.publicState()) !== before) await this.broadcast();
    return next;
  }
}

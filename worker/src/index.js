// DaRo VT Musikwünsche, Backend
// Gäste suchen Songs, wünschen und stimmen ab.
// Kurz vor Ende des laufenden Songs gibt das Backend den Wunsch mit den meisten Stimmen an Spotify.
// Ist die Liste leer, läuft die Ersatz-Playlist weiter.

import { DurableObject } from "cloudflare:workers";
import { connect } from "cloudflare:sockets";

// ---------- Einstellungen ----------
const VERSION = "9.1";                 // damit man von außen prüfen kann, ob das Update hochgeladen ist
const MAX_OPEN_WISHES = 10;          // offene Wünsche pro Handy
const WISH_BATCH = 5;                // so viele Wünsche gehen direkt hintereinander
const WISH_PAUSE_MS = 2 * 60 * 1000; // danach diese Pause
const LEAD_MS = 20 * 1000;           // so lange vor Songende geht der nächste Wunsch an Spotify
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const SEARCH_LIMIT_PER_5MIN = 60;    // Suchen pro Handy in 5 Minuten (Vorschläge beim Tippen zählen mit)
const MARKET = "DE";
const REPLAY_BLOCK_MS = 30 * 60 * 1000; // gelaufener Song ist so lange gesperrt (Admin darf trotzdem)
const KICK_SCORE = -3;               // ab dieser Stimmenzahl fliegt ein Song raus
const PLAYLIST_MAX = 300;            // höchstens so viele Songs aus einer Playlist
const DEFAULT_MAX_MINUTES = 7;       // längere Songs können Gäste nicht wünschen (im Admin einstellbar)
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000; // so lange bleibt man im Admin angemeldet
const ADMIN_MAX_FAILS = 10;          // so viele falsche Passwörter ...
const ADMIN_LOCK_MS = 15 * 60 * 1000; // ... dann ist der Admin so lange gesperrt
const IP_WISH_LIMIT = 40;            // Wünsche pro Internetanschluss in 2 Minuten (großzügig, wegen gemeinsamem WLAN)
const DAY_MS = 24 * 60 * 60 * 1000;
const PUBLIC_QUEUE_MAX = 50;         // so viele Songs bekommen die Gäste-Handys (spart Daten bei großen Playlists)
const SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing";

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.SITE_URL || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Token, X-Device-Id",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

// Nur Anfragen von der eigenen Seite (oder ganz ohne Herkunft, z. B. Prüfung im Browser) zulassen
function originAllowed(request, env) {
  const origin = request.headers.get("Origin");
  return !origin || !env.SITE_URL || origin === env.SITE_URL;
}

// Fehler, deren Text der Gast oder Admin sehen darf
// Passwort sicher speichern (PBKDF2, 100.000 Runden)
async function hashPassword(pw, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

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
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders(env) });
    const path = new URL(request.url).pathname;
    // Schreibende Anfragen, Admin und Live-Verbindung nur von der eigenen Seite
    if ((request.method === "POST" || path.startsWith("/api/admin/") || path === "/api/live") && !originAllowed(request, env)) {
      return new Response(JSON.stringify({ error: "Nicht erlaubt" }), { status: 403, headers: { "Content-Type": "application/json" } });
    }
    const stub = env.PARTY.get(env.PARTY.idFromName("party"));
    const res = await stub.fetch(request);
    if (res.status === 101) return res; // Live-Verbindung nicht anfassen
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(corsHeaders(env))) out.headers.set(k, v);
    return out;
  },
};

// Spotify-Song in eine kleine, einheitliche Form bringen
function toTrack(item) {
  const imgs = (item.album && item.album.images) || [];
  const img = imgs.find((i) => i.width && i.width <= 320) || imgs[imgs.length - 1] || imgs[0];
  return {
    id: item.id,
    uri: item.uri,
    title: item.name,
    artist: (item.artists || []).map((a) => a.name).join(", "),
    artists: (item.artists || []).map((a) => a.name),
    image: img ? img.url : null,
    durationMs: item.duration_ms,
    explicit: !!item.explicit,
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

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();
}

// "Atemlos durch die Nacht - Live" und "Atemlos (Remix)" ergeben denselben Schlüssel
function baseKey(track) {
  let t = norm(track.title);
  t = t.replace(/\s*[(\[].*?[)\]]\s*/g, " ");       // alles in Klammern weg
  t = t.replace(/\s+-\s+.*$/, "");                    // alles nach " - " weg
  t = t.replace(/\s+(feat|ft)\.?\s.*$/, "");          // feat. ... weg
  t = t.replace(/[^a-z0-9äöüß ]/g, "").replace(/\s+/g, " ").trim();
  const a = norm((track.artists && track.artists[0]) || track.artist || "");
  return t + "|" + a;
}

function vipEntry(v) {
  if (!v) return null;
  return typeof v === "number" ? { at: v, name: "" } : v;
}

function score(w) {
  return Object.values(w.votes || {}).reduce((a, b) => a + b, 0);
}

// Reihenfolge: meiste Stimmen zuerst, bei Gleichstand wer zuerst gewünscht hat
// Vom Admin hinzugefügte Songs ("pinned") stehen immer ganz oben
function sortQueue(queue) {
  return queue.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.pinnedAt || 0) - (a.pinnedAt || 0) || score(b) - score(a) || a.at - b.at);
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
      if (p === "/api/version") return json({ version: VERSION });
      if (p === "/api/search" && request.method === "GET") return json(await this.search(url, request));
      if (p === "/api/wish" && request.method === "POST") return json(await this.wish(request));
      if (p === "/api/vote" && request.method === "POST") return json(await this.vote(request));
      if (p === "/api/vip" && request.method === "POST") return json(await this.vipJoin(request));
      if (p === "/callback") return this.callback(url);
      if (p === "/api/admin/login" && request.method === "POST") return json(await this.adminLogin(request));
      if (p === "/api/admin/reset-start" && request.method === "POST") return json(await this.resetStart(url));

      if (p.startsWith("/api/admin/")) {
        await this.checkAdmin(request);
        const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
        if (p === "/api/admin/status") return json(await this.adminStatus());
        if (p === "/api/admin/spotify-login") return json(await this.spotifyLoginUrl(url));
        if (p === "/api/admin/settings") return json(await this.saveSettings(body));
        if (p === "/api/admin/start") return json(await this.start());
        if (p === "/api/admin/stop") return json(await this.stop());
        if (p === "/api/admin/skip") return json(await this.skip());
        if (p === "/api/admin/pause") return json(await this.pause(body));
        if (p === "/api/admin/remove") return json(await this.removeWish(body));
        if (p === "/api/admin/nogo") return json(await this.noGo(body));
        if (p === "/api/admin/unblock") return json(await this.unblock());
        if (p === "/api/admin/vip-code") return json(await this.vipCode(false));
        if (p === "/api/admin/vip-reset") return json(await this.vipCode(true));
        if (p === "/api/admin/vip-device") return json(await this.vipFromWish(body));
        if (p === "/api/admin/event") return json(await this.newEvent(body));
        if (p === "/api/admin/import") return json(await this.importPlaylist(body));
        if (p === "/api/admin/add") return json(await this.adminAdd(body));
        if (p === "/api/admin/logout") return json(await this.adminLogout(request));
        if (p === "/api/admin/options") return json(await this.saveOptions(body));
        if (p === "/api/admin/pin") return json(await this.pinWish(body));
        if (p === "/api/admin/password") return json(await this.setPassword(request, body));
        if (p === "/api/admin/app-creds") return json(await this.saveCreds(body));
        if (p === "/api/admin/mail") return json(await this.saveMail(body));
        if (p === "/api/admin/mail-test") return json(await this.mailTest());
        if (p === "/api/admin/queue-clear") {
          await this.save("strays", {});
          return json({ ok: true });
        }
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
  // Anmelden: Passwort prüfen, dann gibt es ein Zugangs-Token für 12 Stunden
  async adminLogin(request) {
    const ip = request.headers.get("CF-Connecting-IP") || "unbekannt";
    const fails = await this.load("adminFails", {});
    const f = fails[ip];
    const body = await request.json().catch(() => ({}));
    if (!body.resetCode && f && f.until && f.until > Date.now()) {
      const min = Math.ceil((f.until - Date.now()) / 60000);
      throw new UserError(`Zu viele falsche Versuche. Bitte in ${min} Minuten nochmal.`, 429);
    }

    // Passwort vergessen: einmaliger Code nach der Anmeldung mit Spotify
    if (body.resetCode) {
      const rc = await this.load("resetCode", null);
      await this.save("resetCode", null);
      if (!rc || rc.code !== String(body.resetCode) || Date.now() > (rc.exp || rc.at + 3 * 60 * 1000)) {
        throw new UserError("Der Link ist abgelaufen. Bitte nochmal auf „Passwort vergessen“ tippen.", 401);
      }
      delete fails[ip];
      await this.save("adminFails", fails);
      return Object.assign(await this.newAdminToken(), { reset: true });
    }

    const pw = String(body.password || "");
    let same;
    const stored = await this.load("adminPass", null);
    if (stored) {
      same = (await hashPassword(pw, stored.salt)) === stored.hash;
    } else {
      const real = this.env.ADMIN_PASSWORD || "";
      same = pw.length === real.length && real.length > 0;
      for (let i = 0; i < Math.min(pw.length, real.length); i++) if (pw[i] !== real[i]) same = false;
    }
    if (!same) {
      await new Promise((r) => setTimeout(r, 700)); // Raten bremsen
      const n = (f && !f.until ? f.n : 0) + 1;
      fails[ip] = n >= ADMIN_MAX_FAILS ? { n, until: Date.now() + ADMIN_LOCK_MS } : { n };
      await this.save("adminFails", fails);
      throw new UserError(n >= ADMIN_MAX_FAILS ? "Zu viele falsche Versuche. Der Admin ist 15 Minuten gesperrt." : "Falsches Passwort", 401);
    }
    delete fails[ip];
    for (const [k, v] of Object.entries(fails)) if (!v.until || v.until < Date.now() - DAY_MS) delete fails[k];
    await this.save("adminFails", fails);
    return this.newAdminToken();
  }

  async newAdminToken() {
    const token = crypto.randomUUID() + crypto.randomUUID();
    const tokens = await this.load("adminTokens", {});
    for (const [t, exp] of Object.entries(tokens)) if (exp < Date.now()) delete tokens[t];
    tokens[token] = Date.now() + ADMIN_SESSION_MS;
    await this.save("adminTokens", tokens);
    return { ok: true, token, expiresAt: tokens[token] };
  }

  async checkAdmin(request) {
    const token = request.headers.get("X-Admin-Token") || "";
    const tokens = await this.load("adminTokens", {});
    if (!token || !tokens[token] || tokens[token] < Date.now()) {
      throw new UserError("Bitte neu anmelden", 401);
    }
  }

  // Neues Admin-Passwort festlegen. Alle anderen Anmeldungen fliegen raus.
  async setPassword(request, body) {
    const pw = String(body.password || "");
    if (pw.length < 8) throw new UserError("Das Passwort braucht mindestens 8 Zeichen.");
    if (pw.length > 200) throw new UserError("Das Passwort ist zu lang.");
    const salt = crypto.randomUUID();
    await this.save("adminPass", { salt, hash: await hashPassword(pw, salt), at: Date.now() });
    const mine = request.headers.get("X-Admin-Token") || "";
    const tokens = await this.load("adminTokens", {});
    await this.save("adminTokens", tokens[mine] ? { [mine]: tokens[mine] } : {});
    return { ok: true };
  }

  // ---------- Zugangsdaten im Speicher der App (überleben jedes Update) ----------
  async creds() {
    if (!this._creds) {
      const saved = await this.load("appCreds", null);
      if (saved && saved.id && saved.secret) this._creds = { id: saved.id, secret: saved.secret, source: "app" };
      else this._creds = { id: this.env.SPOTIFY_CLIENT_ID || "", secret: this.env.SPOTIFY_CLIENT_SECRET || "", source: "cloudflare" };
    }
    return this._creds;
  }

  async saveCreds(body) {
    const id = String(body.clientId || "").trim();
    const secret = String(body.clientSecret || "").trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) throw new UserError("Die Client ID sieht nicht richtig aus. Sie hat 32 Zeichen.");
    if (!/^[0-9a-f]{32}$/i.test(secret)) throw new UserError("Das Client Secret sieht nicht richtig aus. Es hat 32 Zeichen.");
    // Erst bei Spotify prüfen, dann speichern
    const res = await fetch(`${this.env.SPOTIFY_ACCOUNTS}/api/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(`${id}:${secret}`) },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    });
    if (!res.ok) throw new UserError("Spotify kennt diese Daten nicht. Bitte nochmal genau abschreiben.");
    await this.save("appCreds", { id, secret, at: Date.now() });
    this._creds = null;
    this.app = null;
    this.searchCache.clear();
    return { ok: true };
  }

  // ---------- E-Mail über Gmail (für "Passwort vergessen") ----------
  async saveMail(body) {
    const user = String(body.user || "").trim().toLowerCase();
    const pass = String(body.pass || "").replace(/\s+/g, "");
    const to = String(body.to || user).trim().toLowerCase();
    if (!/^[^@\s]+@(gmail|googlemail)\.com$/.test(user)) throw new UserError("Bitte eine Gmail-Adresse eintragen.");
    if (!/^[a-z]{16}$/i.test(pass)) throw new UserError("Das App-Passwort von Google hat 16 Buchstaben.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new UserError("Die Empfänger-Adresse sieht nicht richtig aus.");
    const mail = { user, pass, to };
    await this.sendMail(mail, "Test: Musikwünsche E-Mail klappt", "Hallo,\n\ndiese Test-Mail zeigt: Der Link für \"Passwort vergessen\" kann an diese Adresse geschickt werden.\n\nDaRo VT Musikwünsche");
    await this.save("mail", mail);
    return { ok: true, to };
  }

  async mailTest() {
    const mail = await this.load("mail", null);
    if (!mail) throw new UserError("E-Mail ist noch nicht eingerichtet.");
    await this.sendMail(mail, "Test: Musikwünsche E-Mail klappt", "Die E-Mail für \"Passwort vergessen\" funktioniert.\n\nDaRo VT Musikwünsche");
    return { ok: true, to: mail.to };
  }

  // Passwort vergessen: Link per E-Mail, sonst Anmeldung mit Spotify
  async resetStart(url) {
    const mail = await this.load("mail", null);
    if (mail && mail.user && mail.pass) {
      const last = await this.load("resetMailAt", 0);
      if (Date.now() - last < 60 * 1000) throw new UserError("Die E-Mail ist schon unterwegs. Bitte eine Minute warten.", 429);
      await this.save("resetMailAt", Date.now());
      const code = crypto.randomUUID() + crypto.randomUUID();
      await this.save("resetCode", { code, at: Date.now(), exp: Date.now() + 30 * 60 * 1000 });
      const link = (this.env.SITE_URL || "") + "/admin.html?reset=" + code;
      await this.sendMail(
        mail,
        "Passwort zurücksetzen: Musikwünsche Admin",
        "Hallo,\n\nmit diesem Link kommst du in den Admin und kannst ein neues Passwort festlegen:\n\n" + link +
          "\n\nDer Link gilt 30 Minuten und nur einmal.\nWenn du das nicht warst, einfach ignorieren.\n\nDaRo VT Musikwünsche"
      );
      const [name, domain] = mail.to.split("@");
      return { mailed: true, to: name.slice(0, 2) + "…@" + domain };
    }
    return this.spotifyLoginUrl(url, "reset");
  }

  // Schickt eine Mail über den Gmail-Server (SMTP mit App-Passwort)
  async sendMail(mail, subject, text) {
    const host = this.env.SMTP_HOST || "smtp.gmail.com";
    const port = Number(this.env.SMTP_PORT || 465);
    const tls = this.env.SMTP_TLS !== "off";
    let socket;
    try {
      socket = connect({ hostname: host, port }, { secureTransport: tls ? "on" : "off" });
    } catch (e) {
      throw new UserError("Der Mail-Server ist nicht erreichbar.", 502);
    }
    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    let buf = "";
    const readReply = async () => {
      // Antwort lesen, bis eine Zeile "123 ..." (ohne Bindestrich) kommt
      for (;;) {
        const lines = buf.split("\r\n");
        for (let i = 0; i < lines.length - 1; i++) {
          if (/^\d{3} /.test(lines[i])) {
            const reply = lines.slice(0, i + 1).join("\n");
            buf = lines.slice(i + 1).join("\r\n");
            return { code: Number(lines[i].slice(0, 3)), text: reply };
          }
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("Verbindung zum Mail-Server abgebrochen");
        buf += dec.decode(value, { stream: true });
      }
    };
    const deadline = Date.now() + 15000;
    const cmd = async (line, expect) => {
      if (line !== null) await writer.write(enc.encode(line + "\r\n"));
      // Hängt der Mail-Server, nicht ewig warten
      const left = deadline - Date.now();
      let timer;
      const r = await Promise.race([
        readReply(),
        new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("Der Mail-Server antwortet nicht")), Math.max(left, 1)))),
      ]).finally(() => clearTimeout(timer));
      if (!expect.includes(r.code)) throw Object.assign(new Error(r.text), { smtpCode: r.code });
      return r;
    };
    const b64 = (str) => btoa(String.fromCharCode(...enc.encode(str)));
    try {
      await cmd(null, [220]);
      await cmd("EHLO musik.darovt.de", [250]);
      await cmd("AUTH PLAIN " + b64("\0" + mail.user + "\0" + mail.pass), [235]);
      await cmd("MAIL FROM:<" + mail.user + ">", [250]);
      await cmd("RCPT TO:<" + mail.to + ">", [250, 251]);
      await cmd("DATA", [354]);
      const body = b64(text).replace(/.{1,76}/g, "$&\r\n");
      const msg = [
        "From: =?UTF-8?B?" + b64("DaRo VT Musikwünsche") + "?= <" + mail.user + ">",
        "To: <" + mail.to + ">",
        "Subject: =?UTF-8?B?" + b64(subject) + "?=",
        "Date: " + new Date().toUTCString().replace("GMT", "+0000"),
        "Message-ID: <" + crypto.randomUUID() + "@musik.darovt.de>",
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        body,
        ".",
      ].join("\r\n");
      await cmd(msg, [250]);
      await writer.write(enc.encode("QUIT\r\n")).catch(() => {});
    } catch (e) {
      if (e.smtpCode === 535 || e.smtpCode === 534) throw new UserError("Gmail hat die Anmeldung abgelehnt. Adresse und App-Passwort prüfen.", 502);
      if (e instanceof UserError) throw e;
      throw new UserError("Die E-Mail konnte nicht verschickt werden: " + String(e.message).slice(0, 120), 502);
    } finally {
      socket.close().catch(() => {});
    }
  }

  async adminLogout(request) {
    const tokens = await this.load("adminTokens", {});
    delete tokens[request.headers.get("X-Admin-Token") || ""];
    await this.save("adminTokens", tokens);
    return { ok: true };
  }

  // Schalter im Admin: Wünsche offen/geschlossen, maximale Songlänge, explizite Songs
  async saveOptions(body) {
    const settings = await this.load("settings", {});
    if (body.wishesClosed !== undefined) settings.wishesClosed = !!body.wishesClosed;
    if (body.hideExplicit !== undefined) settings.hideExplicit = !!body.hideExplicit;
    if (body.maxMinutes !== undefined) {
      const m = Number(body.maxMinutes);
      settings.maxMinutes = m > 0 && m <= 60 ? Math.round(m) : 0; // 0 = keine Grenze
    }
    await this.save("settings", settings);
    this.searchCache.clear();
    await this.broadcast();
    return { ok: true };
  }

  async adminStatus() {
    const settings = await this.load("settings", {});
    const sp = await this.load("spotify", null);
    const blocked = await this.load("blocked", {});
    await this.isVip("-"); // alte VIP-Einträge aufräumen
    const vips = await this.load("vips", {});
    const c = await this.creds();
    const mail = await this.load("mail", null);
    return {
      appCreds: c.id && c.secret ? c.source : "fehlt",
      appClientId: c.id ? c.id.slice(0, 6) + "…" : "",
      mailSetup: !!(mail && mail.user && mail.pass),
      queueBlocked: Object.keys(await this.load("strays", {})).length > 0,
      mailTo: mail ? mail.to || mail.user : "",
      spotifyConnected: !!(sp && sp.refreshToken),
      fallbackUri: settings.fallbackUri || "",
      fallbackName: settings.fallbackName || "",
      running: !!settings.running,
      noGoArtists: settings.noGoArtists || [],
      noGoTracks: settings.noGoTracks || [],
      blockedCount: Object.keys(blocked).length,
      vipCount: Object.keys(vips).length,
      vipWishes: (await this.load("queue", [])).filter((w) => vips[w.device]).map((w) => w.wishId),
      eventName: settings.eventName || "",
      wishLabels: await this.wishLabels(),
      lastError: await this.recentError(15 * 60 * 1000),
      wishesClosed: !!settings.wishesClosed,
      hideExplicit: !!settings.hideExplicit,
      maxMinutes: settings.maxMinutes === undefined ? DEFAULT_MAX_MINUTES : settings.maxMinutes,
      warnings: await this.warnings(settings, sp),
      state: await this.publicState(true),
    };
  }

  async recentError(maxAge) {
    const err = await this.load("lastError", null);
    return err && Date.now() - err.at < maxAge ? err : null;
  }

  // Warnungen für den roten Balken im Admin
  async warnings(settings, sp) {
    const out = [];
    const c = await this.creds();
    if (!c.id || !c.secret) out.push("Die Spotify-App-Daten fehlen. Ohne sie geht die Suche nicht. Im Reiter Einrichten bei Spotify-App eintragen.");
    const strays = await this.load("strays", {});
    if (Object.keys(strays).length) {
      out.push("In Spotify stehen noch Songs in der Warteschlange (z. B. eine Playlist, die du dort hinzugefügt hast). Wünsche starten deshalb mit hartem Übergang. Besser: Playlist in Spotify normal abspielen statt zur Warteschlange hinzufügen.");
    }
    if (!sp || !sp.refreshToken) out.push("Spotify ist nicht verbunden. Im Reiter Einrichten bei Spotify-Verbindung neu verbinden.");
    if (settings.running) {
      const err = await this.recentError(3 * 60 * 1000);
      if (err) out.push("Problem mit Spotify: " + err.message);
      const now = await this.load("now", null);
      if (!now || !now.track) out.push("Auf dem Tablet läuft gerade nichts. Ist Spotify offen?");
      else if (!now.isPlaying) out.push("Die Musik ist pausiert.");
    }
    if (settings.wishesClosed) out.push("Wünsche sind geschlossen. Gäste können gerade nichts wünschen.");
    return out;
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
        // Name ist nur Deko
      }
    }
    await this.save("settings", settings);
    return { ok: true, fallbackUri: settings.fallbackUri, fallbackName: settings.fallbackName };
  }

  async activeDevice() {
    const devices = (await this.spotify("GET", "/me/player/devices")) || { devices: [] };
    const list = devices.devices || [];
    const dev = list.find((d) => d.is_active) || list[0];
    if (!dev) {
      throw new UserError("Kein Spotify-Gerät gefunden. Öffne Spotify auf dem Tablet, spiel kurz einen Song an und versuch es nochmal.");
    }
    return dev;
  }

  async start() {
    const settings = await this.load("settings", {});
    if (!settings.fallbackUri) throw new UserError("Bitte zuerst eine Ersatz-Playlist speichern.");
    const dev = await this.activeDevice();
    const shuffle = () => this.spotify("PUT", `/me/player/shuffle?state=true&device_id=${encodeURIComponent(dev.id)}`).then(() => true, () => false);
    const shuffledBefore = await shuffle(); // klappt nur, wenn das Gerät schon aktiv ist
    await this.spotify("PUT", `/me/player/play?device_id=${encodeURIComponent(dev.id)}`, { context_uri: settings.fallbackUri });
    if (!shuffledBefore) await shuffle(); // Zufallswiedergabe ist nett, aber nicht wichtig
    settings.running = true;
    await this.save("settings", settings);
    await this.save("lastError", null);
    await this.syncNow();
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

  // Überspringen: Gibt es Wünsche, kommt der mit den meisten Votes sofort dran
  async skip() {
    let upNext = await this.load("upNext", null);
    const queue = sortQueue(await this.load("queue", []));
    let playing = null;
    if (!upNext && queue.length) {
      // Wunsch bei Spotify einreihen, dann weiterschalten
      const w = queue.shift();
      await this.save("queue", queue);
      upNext = await this.sendWish(w);
    }
    if (upNext) playing = upNext.track.title;
    if (upNext && upNext.direct && !upNext.played) await this.playDirect(upNext);
    else await this.spotify("POST", "/me/player/next");
    await this.syncNow();
    return { ok: true, playing };
  }

  // Nach Überspringen/Pause sofort nachschauen, was läuft, und allen Handys zeigen.
  // Klappt auch, wenn die Automatik aus ist.
  async syncNow() {
    await new Promise((r) => setTimeout(r, 1200)); // Spotify braucht kurz zum Umschalten
    try {
      const pb = await this.spotify("GET", "/me/player?additional_types=track");
      if (pb && pb.item) await this.updateNow(pb);
    } catch (e) {
      // nicht schlimm, die Automatik schaut später sowieso nach
    }
    const settings = await this.load("settings", {});
    if (settings.running) await this.ctx.storage.setAlarm(Date.now() + 2000);
    await this.broadcast();
  }

  async pause(body) {
    try {
      if (body.resume) await this.spotify("PUT", "/me/player/play");
      else await this.spotify("PUT", "/me/player/pause");
    } catch (e) {
      // Spotify meldet 403, wenn es schon läuft bzw. schon pausiert ist. Das ist kein echter Fehler.
      if (!/Fehler 403/.test(e.message)) throw e;
    }
    await this.syncNow();
    return { ok: true };
  }

  // Wunsch ganz nach oben holen (oder wieder normal einsortieren)
  async pinWish(body) {
    const queue = await this.load("queue", []);
    const w = queue.find((x) => x.wishId === body.wishId);
    if (!w) throw new UserError("Diesen Wunsch gibt es nicht mehr.");
    w.pinned = !w.pinned;
    if (w.pinned) w.pinnedAt = Date.now();
    await this.save("queue", sortQueue(queue));
    await this.wakeForFirstWish(queue);
    await this.broadcast();
    return { ok: true, pinned: w.pinned };
  }

  // Wunsch löschen, optional Song sperren und/oder Handy sperren
  async removeWish(body) {
    const queue = await this.load("queue", []);
    const idx = queue.findIndex((w) => w.wishId === body.wishId);
    if (idx < 0) throw new UserError("Diesen Wunsch gibt es nicht mehr.");
    const [w] = queue.splice(idx, 1);
    const settings = await this.load("settings", {});
    if (body.banTrack) {
      settings.noGoTracks = settings.noGoTracks || [];
      if (!settings.noGoTracks.some((t) => t.id === w.track.id)) {
        settings.noGoTracks.push({ id: w.track.id, title: w.track.title, artist: w.track.artist });
      }
      await this.save("settings", settings);
    }
    let rest = queue;
    if (body.blockDevice && !validDeviceId(w.device)) throw new UserError("Dieser Wunsch kommt nicht von einem Handy.");
    if (body.blockDevice) {
      const blocked = await this.load("blocked", {});
      blocked[w.device] = Date.now();
      await this.save("blocked", blocked);
      rest = queue.filter((x) => x.device !== w.device); // alle Wünsche dieses Handys weg
      for (const x of rest) if (x.votes) delete x.votes[w.device]; // und seine Stimmen
      sortQueue(rest);
    }
    await this.save("queue", rest);
    await this.broadcast();
    return { ok: true };
  }

  // No-Go-Künstler hinzufügen/entfernen, gesperrten Song wieder freigeben
  async noGo(body) {
    const settings = await this.load("settings", {});
    settings.noGoArtists = settings.noGoArtists || [];
    settings.noGoTracks = settings.noGoTracks || [];
    if (body.addArtist) {
      const name = String(body.addArtist).trim().slice(0, 80);
      if (name && !settings.noGoArtists.some((a) => norm(a) === norm(name))) settings.noGoArtists.push(name);
    }
    if (body.removeArtist) settings.noGoArtists = settings.noGoArtists.filter((a) => a !== body.removeArtist);
    if (body.removeTrack) settings.noGoTracks = settings.noGoTracks.filter((t) => t.id !== body.removeTrack);
    await this.save("settings", settings);
    // Wünsche, die jetzt ein No-Go sind, aus der Liste nehmen
    const queue = await this.load("queue", []);
    const rest = queue.filter((w) => !this.isNoGo(w.track, settings));
    if (rest.length !== queue.length) {
      await this.save("queue", rest);
      await this.broadcast();
    }
    this.searchCache.clear();
    return { ok: true, noGoArtists: settings.noGoArtists, noGoTracks: settings.noGoTracks };
  }

  async unblock() {
    await this.save("blocked", {});
    return { ok: true };
  }

  // Für Gäste nicht wünschbar: zu lang oder explizit (wenn ausgeblendet)
  guestBlockReason(track, settings) {
    const max = settings.maxMinutes === undefined ? DEFAULT_MAX_MINUTES : settings.maxMinutes;
    if (max && track.durationMs > max * 60 * 1000) return `Songs über ${max} Minuten können heute nicht gewünscht werden.`;
    if (settings.hideExplicit && track.explicit) return "Dieser Song kann heute leider nicht gewünscht werden.";
    return null;
  }

  isNoGo(track, settings) {
    if ((settings.noGoTracks || []).some((t) => t.id === track.id)) return true;
    const banned = (settings.noGoArtists || []).map(norm);
    const names = (track.artists || [track.artist]).map(norm);
    return names.some((n) => banned.some((b) => b && (n === b || n.includes(b))));
  }

  // ---------- Spotify-Login (nur für dich als Host) ----------
  async spotifyLoginUrl(url, mode) {
    if (!(await this.creds()).id) throw new UserError("Die Spotify-App-Daten fehlen. Im Admin unter Einrichten, Spotify-App eintragen.", 503);
    if (mode === "reset" && !(await this.ownerId())) {
      throw new UserError("Geht gerade nicht, weil Spotify nicht verbunden ist. Bitte das Passwort bei Cloudflare neu setzen.");
    }
    const state = crypto.randomUUID();
    await this.save("oauthState", { state, at: Date.now(), mode: mode || "connect" });
    const q = new URLSearchParams({
      response_type: "code",
      client_id: (await this.creds()).id,
      scope: mode === "reset" ? "user-read-private" : SCOPES,
      redirect_uri: url.origin + "/callback",
      state,
      show_dialog: "true", // immer fragen, damit man das Konto wechseln kann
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
        Authorization: "Basic " + btoa(`${(await this.creds()).id}:${(await this.creds()).secret}`),
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: url.origin + "/callback" }),
    });
    if (!res.ok) {
      console.error("Token-Tausch fehlgeschlagen", res.status, await res.text());
      return Response.redirect(back + "?spotify=fehler", 302);
    }
    const data = await res.json();

    // Passwort vergessen: Ist das dasselbe Spotify-Konto, das mit der App verbunden ist?
    if (saved.mode === "reset") {
      const owner = await this.ownerId();
      const me = await fetch(this.env.SPOTIFY_API + "/me", { headers: { Authorization: "Bearer " + data.access_token } })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!owner || !me || me.id !== owner) return Response.redirect(back + "?reset=fehler", 302);
      const code = crypto.randomUUID();
      await this.save("resetCode", { code, at: Date.now() });
      return Response.redirect(back + "?reset=" + code, 302);
    }

    await this.save("spotify", {
      refreshToken: data.refresh_token,
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    });
    this.searchCache.clear();
    await this.save("ownerId", null);
    await this.ownerId(); // Konto merken, für "Passwort vergessen"
    return Response.redirect(back + "?spotify=ok", 302);
  }

  // Die Spotify-Kennung des verbundenen Kontos (gemerkt, damit es auch ohne Verbindung klappt)
  async ownerId() {
    let id = await this.load("ownerId", null);
    if (id) return id;
    try {
      const me = await this.spotify("GET", "/me");
      id = me && me.id;
      if (id) await this.save("ownerId", id);
    } catch (e) {
      id = null;
    }
    return id;
  }

  async token() {
    const sp = await this.load("spotify", null);
    if (!sp || !sp.refreshToken) throw new UserError("Spotify ist noch nicht verbunden.", 503);
    if (sp.accessToken && sp.expiresAt > Date.now() + 60 * 1000) return sp.accessToken;
    const res = await fetch(`${this.env.SPOTIFY_ACCOUNTS}/api/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${(await this.creds()).id}:${(await this.creds()).secret}`),
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: sp.refreshToken }),
    });
    if (!res.ok) {
      const txt = await res.text();
      if (res.status === 400) {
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

  async spotify(method, path, body, retried) {
    const t = await this.token();
    const res = await fetch(this.env.SPOTIFY_API + path, {
      method,
      headers: Object.assign({ Authorization: `Bearer ${t}` }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) {
      // Zugang abgelaufen: erneuern und noch einmal versuchen
      const sp = await this.load("spotify", null);
      if (sp) {
        sp.expiresAt = 0;
        await this.save("spotify", sp);
      }
      return this.spotify(method, path, body, true);
    }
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

  // ---------- Gäste: Suche (auch für Vorschläge beim Tippen) ----------
  async search(url, request) {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
    if (q.length < 2) throw new UserError("Bitte mindestens 2 Buchstaben eingeben.");
    const device = request.headers.get("X-Device-Id");
    if (validDeviceId(device)) {
      const now = Date.now();
      const times = (this.searchCount.get(device) || []).filter((t) => now - t < 5 * 60 * 1000);
      if (times.length >= SEARCH_LIMIT_PER_5MIN) throw new UserError("Bitte einen Moment warten und dann weitersuchen.", 429);
      times.push(now);
      this.searchCount.set(device, times);
      if (this.searchCount.size > 2000) this.searchCount.clear(); // Speicher aufräumen
    }
    const key = (url.searchParams.get("admin") ? "admin:" : "") + norm(q);
    const hit = this.searchCache.get(key);
    if (hit && Date.now() - hit.at < SEARCH_CACHE_MS) return { results: await this.withStatus(hit.results) };
    let data;
    try {
      data = await this.searchSpotify(q);
    } catch (e) {
      // Gäste bekommen eine verständliche Meldung, die Details landen im Admin
      await this.save("lastError", { at: Date.now(), message: "Suche: " + e.message });
      throw new UserError("Die Suche klappt gerade nicht. Bitte gleich nochmal versuchen.", 503);
    }
    const settings = await this.load("settings", {});
    let results = ((data && data.tracks && data.tracks.items) || [])
      .filter(Boolean)
      .map(toTrack)
      .filter((t) => !this.isNoGo(t, settings));
    // Bei Gästen zu lange bzw. explizite Songs gar nicht erst anzeigen (Admin sieht alles)
    if (!url.searchParams.get("admin")) results = results.filter((t) => !this.guestBlockReason(t, settings));
    for (const t of results) this.trackCache.set(t.id, t);
    this.searchCache.set(key, { at: Date.now(), results });
    if (this.searchCache.size > 500) this.searchCache.delete(this.searchCache.keys().next().value);
    return { results: await this.withStatus(results) };
  }

  // Zu jedem Treffer: Steht er schon auf der Liste? Läuft er? Ist er noch gesperrt?
  async withStatus(results) {
    const queue = await this.load("queue", []);
    const upNext = await this.load("upNext", null);
    const now = await this.load("now", null);
    const played = await this.load("played", {});
    const byKey = new Map(queue.map((w) => [baseKey(w.track), w]));
    return results.map((t) => {
      const key = baseKey(t);
      let status = null;
      let wishId = null;
      let minutes = null;
      if (now && now.track && baseKey(now.track) === key) status = "playing";
      else if (upNext && baseKey(upNext.track) === key) status = "next";
      else if (byKey.has(key)) {
        status = "queued";
        wishId = byKey.get(key).wishId;
      } else if (played[key] && Date.now() - played[key] < REPLAY_BLOCK_MS) {
        status = "played";
        minutes = Math.ceil((played[key] + REPLAY_BLOCK_MS - Date.now()) / 60000);
      }
      return Object.assign({}, t, { status, wishId, minutes });
    });
  }

  // Suche bei Spotify. Es gibt drei Wege; der Weg, der zuletzt geklappt hat,
  // wird gemerkt und zuerst probiert (spart Zeit und Spotify-Anfragen).
  async searchSpotify(q) {
    const params = (market) => new URLSearchParams(market ? { q, type: "track", limit: "10", market: MARKET } : { q, type: "track", limit: "10" });
    const ways = {
      app: async () => {
        const t = await this.appToken();
        const res = await fetch(`${this.env.SPOTIFY_API}/search?${params(true)}`, { headers: { Authorization: `Bearer ${t}` } });
        if (res.status === 429) throw new UserError("Spotify bremst gerade. Bitte kurz warten.", 503);
        if (!res.ok) throw new UserError(`Spotify meldet Fehler ${res.status}: ${(await res.text()).slice(0, 150)}`, 502);
        return res.json();
      },
      userMarket: () => this.spotify("GET", `/search?${params(true)}`),
      user: () => this.spotify("GET", `/search?${params(false)}`),
    };
    if (!this.searchWay) this.searchWay = await this.load("searchWay", "app");
    const order = [this.searchWay, ...Object.keys(ways).filter((k) => k !== this.searchWay)];
    let lastErr = null;
    for (const way of order) {
      try {
        const data = await ways[way]();
        if (way !== this.searchWay) {
          this.searchWay = way;
          await this.save("searchWay", way);
        }
        return data;
      } catch (e) {
        lastErr = e;
        if (!/Fehler 40[03]/.test(e.message) && !/App-Zugang/.test(e.message)) throw e;
      }
    }
    throw lastErr;
  }

  async appToken() {
    if (this.app && this.app.expiresAt > Date.now() + 60000) return this.app.token;
    const res = await fetch(`${this.env.SPOTIFY_ACCOUNTS}/api/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${(await this.creds()).id}:${(await this.creds()).secret}`),
      },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    });
    if (!res.ok) throw new Error("App-Zugang fehlgeschlagen");
    const data = await res.json();
    this.app = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
    return this.app.token;
  }

  // ---------- VIP: Handys ohne Wunsch-Grenzen (z. B. Geburtstagskind) ----------
  async isVip(device) {
    const vips = await this.load("vips", {});
    let changed = false;
    for (const [d, v] of Object.entries(vips)) {
      if (Date.now() - vipEntry(v).at > DAY_MS) {
        delete vips[d]; // Datenschutz: nach 24 Stunden vergessen
        changed = true;
      }
    }
    if (changed) await this.save("vips", vips);
    return !!vips[device];
  }

  async vipJoin(request) {
    const device = request.headers.get("X-Device-Id");
    if (!validDeviceId(device)) throw new UserError("Bitte die Seite neu laden.");
    const body = await request.json().catch(() => ({}));
    const settings = await this.load("settings", {});
    if (!settings.vipCode || String(body.code || "") !== settings.vipCode) {
      throw new UserError("Dieser VIP-Link gilt nicht mehr.", 403);
    }
    const vips = await this.load("vips", {});
    const old = vipEntry(vips[device]);
    vips[device] = { at: Date.now(), name: old ? old.name : "" };
    await this.save("vips", vips);
    return { ok: true, message: "Sie können unbegrenzt Songs wünschen." };
  }

  async vipCode(reset) {
    const settings = await this.load("settings", {});
    if (!settings.vipCode || reset) {
      settings.vipCode = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      await this.save("settings", settings);
    }
    if (reset) await this.save("vips", {});
    return { ok: true, code: settings.vipCode };
  }

  async vipFromWish(body) {
    const queue = await this.load("queue", []);
    const w = queue.find((x) => x.wishId === body.wishId);
    if (!w) throw new UserError("Diesen Wunsch gibt es nicht mehr.");
    if (!validDeviceId(w.device)) throw new UserError("Dieser Wunsch kommt nicht von einem Handy.");
    const vips = await this.load("vips", {});
    vips[w.device] = { at: Date.now(), name: String(body.name || "").trim().slice(0, 30) };
    await this.save("vips", vips);
    await this.broadcast();
    return { ok: true };
  }

  // ---------- Namen für die Admin-Ansicht: Gast 1, Gast 2 ... ----------
  async labelFor(device) {
    if (!validDeviceId(device)) return;
    const labels = await this.load("labels", { next: 1, map: {} });
    if (!labels.map[device]) {
      labels.map[device] = labels.next++;
      await this.save("labels", labels);
    }
  }

  async wishLabels() {
    const queue = await this.load("queue", []);
    const labels = await this.load("labels", { next: 1, map: {} });
    const vips = await this.load("vips", {});
    const out = {};
    for (const w of queue) {
      if (w.device === "playlist") out[w.wishId] = "Aus Playlist";
      else if (w.device === "admin") out[w.wishId] = "Von dir";
      else {
        const v = vipEntry(vips[w.device]);
        const n = labels.map[w.device] ? "Gast " + labels.map[w.device] : "Gast";
        out[w.wishId] = v ? "VIP " + (v.name || n) : n;
      }
    }
    return out;
  }

  // ---------- Neue Veranstaltung: alles vom letzten Mal leeren ----------
  async newEvent(body) {
    const name = String(body.name || "").trim().slice(0, 60);
    const settings = await this.load("settings", {});
    settings.eventName = name;
    settings.vipCode = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    settings.noGoTracks = [];
    if (body.clearNoGo) settings.noGoArtists = [];
    await this.save("settings", settings);
    for (const key of ["queue", "upNext", "blocked", "vips", "devices", "labels", "played", "history"]) await this.ctx.storage.delete(key);
    this.searchCache.clear();
    await this.broadcast();
    return { ok: true };
  }

  // ---------- Admin fügt selbst einen Song hinzu (ohne Grenzen, ganz oben) ----------
  async adminAdd(body) {
    const id = String(body.trackId || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new UserError("Unbekannter Song.");
    const queue = await this.load("queue", []);
    const found = queue.find((w) => w.track.id === id);
    if (found) {
      found.pinned = true;
      found.pinnedAt = Date.now();
      await this.save("queue", sortQueue(queue));
      await this.broadcast();
      return { ok: true, message: "Stand schon drauf, jetzt ganz oben." };
    }
    let track = this.trackCache.get(id);
    if (!track) track = toTrack(await this.spotify("GET", `/tracks/${id}?market=${MARKET}`));
    queue.push({ wishId: crypto.randomUUID(), track, device: "admin", at: Date.now(), votes: {}, pinned: true, pinnedAt: Date.now() });
    await this.save("queue", sortQueue(queue));
    await this.wakeForFirstWish(queue);
    await this.broadcast();
    return { ok: true, message: "Hinzugefügt, steht ganz oben." };
  }

  // ---------- Playlist vom Kunden komplett in die Warteliste ----------
  async importPlaylist(body) {
    const uri = playlistUriFrom(body.link);
    if (!uri) throw new UserError("Das sieht nicht nach einem Spotify-Playlist-Link aus.");
    const id = uri.split(":")[2];
    const settings = await this.load("settings", {});
    const queue = await this.load("queue", []);
    const have = new Set(queue.map((w) => baseKey(w.track)));
    let added = 0;
    let skipped = 0;
    let offset = 0;
    let total = null;
    let gotItems = false;
    while (offset < PLAYLIST_MAX) {
      let data;
      try {
        data = await this.spotify("GET", `/playlists/${id}/items?limit=50&offset=${offset}&market=${MARKET}`);
      } catch (e) {
        if (/Fehler 40[134]/.test(e.message)) data = null;
        else throw e;
      }
      if (!data) break;
      const list = (data && (data.items || (data.tracks && data.tracks.items))) || [];
      if (Array.isArray(list)) gotItems = true;
      total = data && typeof data.total === "number" ? data.total : total;
      for (const it of list) {
        const item = it && (it.item || it.track);
        if (!item || item.type === "episode" || !item.id) continue;
        const t = toTrack(item);
        const key = baseKey(t);
        if (have.has(key) || this.isNoGo(t, settings)) {
          skipped++;
          continue;
        }
        have.add(key);
        queue.push({ wishId: crypto.randomUUID(), track: t, device: "playlist", at: Date.now() + added, votes: {} });
        added++;
      }
      offset += 50;
      if (!list.length || (total !== null && offset >= total)) break;
    }
    if (!gotItems || (added === 0 && skipped === 0)) {
      throw new UserError("Spotify gibt die Songs dieser Playlist nicht heraus. Speichere sie zuerst als eigene Playlist (drei Punkte, Zu anderer Playlist hinzufügen, Neue Playlist) und nimm dann deren Link.");
    }
    await this.save("queue", sortQueue(queue));
    await this.wakeForFirstWish(queue);
    await this.broadcast();
    return { ok: true, added, skipped };
  }

  // Wecker rechtzeitig vor Songende stellen, wenn bisher nichts in der Liste war
  async wakeForFirstWish(queue) {
    const settings = await this.load("settings", {});
    const upNext = await this.load("upNext", null);
    const now = await this.load("now", null);
    if (!settings.running || upNext || !queue.length) return;
    const endsAt = (now && now.endsAt) || 0;
    const when = Math.max(Date.now() + 500, endsAt - LEAD_MS - 2000);
    const current = await this.ctx.storage.getAlarm();
    if (!current || current > when) await this.ctx.storage.setAlarm(when);
  }

  async checkBlocked(device) {
    const blocked = await this.load("blocked", {});
    // Datenschutz: Sperren nach 24 Stunden aufheben
    let changed = false;
    for (const [d, at] of Object.entries(blocked)) {
      if (Date.now() - at > DAY_MS) {
        delete blocked[d];
        changed = true;
      }
    }
    if (changed) await this.save("blocked", blocked);
    if (blocked[device]) throw new UserError("Von diesem Handy sind keine Wünsche mehr möglich.", 403);
  }

  // ---------- Gäste: Wunsch ----------
  async wish(request) {
    const device = request.headers.get("X-Device-Id");
    if (!validDeviceId(device)) throw new UserError("Bitte die Seite neu laden.");
    await this.checkBlocked(device);
    const settingsNow = await this.load("settings", {});
    if (settingsNow.wishesClosed) throw new UserError("Die Musikwünsche sind gerade geschlossen.", 403);
    // Grenze pro Internetanschluss (gegen gefälschte Handy-Kennungen)
    const ip = request.headers.get("CF-Connecting-IP") || "";
    if (ip) {
      this.ipWishes = this.ipWishes || new Map();
      const times = (this.ipWishes.get(ip) || []).filter((t) => Date.now() - t < 2 * 60 * 1000);
      if (times.length >= IP_WISH_LIMIT) throw new UserError("Gerade kommen zu viele Wünsche auf einmal. Bitte kurz warten.", 429);
      times.push(Date.now());
      this.ipWishes.set(ip, times);
      if (this.ipWishes.size > 2000) this.ipWishes.clear(); // Speicher aufräumen
    }
    const body = await request.json().catch(() => ({}));
    const id = String(body.trackId || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new UserError("Unbekannter Song.");

    const queue = await this.load("queue", []);
    const upNext = await this.load("upNext", null);
    const now = await this.load("now", null);
    const settings = await this.load("settings", {});

    // Song-Daten holen (für Remix-Erkennung nötig)
    let track = this.trackCache.get(id);
    if (!track) {
      const item = await this.spotify("GET", `/tracks/${id}?market=${MARKET}`);
      track = toTrack(item);
    }
    const key = baseKey(track);

    // Steht schon drauf (auch als andere Version): zählt als Stimme
    const existing = queue.find((w) => w.track.id === id || baseKey(w.track) === key);
    if (existing) {
      existing.votes = existing.votes || {};
      if (existing.votes[device] === 1) return { ok: false, already: true, wishId: existing.wishId, message: "Sie haben für diesen Song schon gevotet." };
      existing.votes[device] = 1;
      await this.save("queue", sortQueue(queue));
      await this.broadcast();
      return { ok: true, upvoted: true, wishId: existing.wishId, vote: 1, message: "Gevotet. Der Song stand schon auf der Liste." };
    }
    if (upNext && baseKey(upNext.track) === key) return { ok: false, already: true, message: "Kommt gleich als Nächstes." };
    if (now && now.track && baseKey(now.track) === key) return { ok: false, already: true, message: "Läuft gerade." };
    const played = await this.load("played", {});
    if (played[key] && Date.now() - played[key] < REPLAY_BLOCK_MS) {
      const min = Math.ceil((played[key] + REPLAY_BLOCK_MS - Date.now()) / 60000);
      throw new UserError(`Lief gerade erst. In ${min} ${min === 1 ? "Minute" : "Minuten"} kann er wieder gewünscht werden.`, 429);
    }

    const vip = await this.isVip(device);
    const devices = await this.load("devices", {});
    const info = devices[device] || { lastWishAt: 0, batch: 0 };
    if (Date.now() - info.lastWishAt >= WISH_PAUSE_MS) info.batch = 0;
    if (!vip) {
      const open = queue.filter((w) => w.device === device).length;
      if (open >= MAX_OPEN_WISHES) {
        throw new UserError(`Höchstens ${MAX_OPEN_WISHES} offene Wünsche pro Handy. Sobald einer gelaufen ist, geht wieder einer.`, 429);
      }
      if (info.batch >= WISH_BATCH) {
        const s = Math.ceil((info.lastWishAt + WISH_PAUSE_MS - Date.now()) / 1000);
        const txt = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} Minuten` : `${s} Sekunden`;
        throw new UserError(`Sie haben ${WISH_BATCH} Songs gewünscht. Die nächsten gehen in ${txt}.`, 429);
      }
    }

    if (this.isNoGo(track, settings)) throw new UserError("Dieser Song kann heute leider nicht gewünscht werden.", 403);
    const reason = this.guestBlockReason(track, settings);
    if (reason) throw new UserError(reason, 403);

    const entry = { wishId: crypto.randomUUID(), track, device, at: Date.now(), votes: { [device]: 1 } };
    queue.push(entry);
    devices[device] = { lastWishAt: Date.now(), batch: info.batch + 1 };
    for (const [d, x] of Object.entries(devices)) {
      if (Date.now() - x.lastWishAt > DAY_MS) delete devices[d]; // Datenschutz
    }
    await this.save("queue", sortQueue(queue));
    await this.save("devices", devices);
    await this.labelFor(device);
    await this.wakeForFirstWish(queue);
    await this.broadcast();
    const left = WISH_BATCH - (info.batch + 1);
    let message = "Steht auf der Liste.";
    if (!vip && left > 0) message += left === 1 ? " Ein Wunsch geht noch direkt." : ` ${left} Wünsche gehen noch direkt.`;
    if (!vip && left === 0) message += " Die nächsten Wünsche gehen in 2 Minuten.";
    return { ok: true, wishId: entry.wishId, vote: 1, message };
  }

  // ---------- Gäste: abstimmen (1 = hoch, -1 = runter, 0 = zurücknehmen) ----------
  async vote(request) {
    const device = request.headers.get("X-Device-Id");
    if (!validDeviceId(device)) throw new UserError("Bitte die Seite neu laden.");
    await this.checkBlocked(device);
    const body = await request.json().catch(() => ({}));
    const value = [1, -1, 0].includes(body.value) ? body.value : null;
    if (value === null) throw new UserError("Ungültige Stimme.");
    const queue = await this.load("queue", []);
    const w = queue.find((x) => x.wishId === body.wishId);
    if (!w) throw new UserError("Dieser Wunsch ist nicht mehr auf der Liste.");
    w.votes = w.votes || {};
    if (value === 0) delete w.votes[device];
    else w.votes[device] = value;
    let kicked = false;
    if (score(w) <= KICK_SCORE && !w.pinned) {
      queue.splice(queue.indexOf(w), 1);
      kicked = true;
    }
    await this.save("queue", sortQueue(queue));
    await this.broadcast();
    return { ok: true, score: score(w), vote: value, kicked, message: kicked ? "Zu viele Gegenstimmen, der Song ist raus." : undefined };
  }

  // ---------- Was alle sehen dürfen (ohne Handy-Kennungen) ----------
  async publicState(full) {
    const settings = await this.load("settings", {});
    const sp = await this.load("spotify", null);
    const now = await this.load("now", null);
    const upNext = await this.load("upNext", null);
    const queue = await this.load("queue", []);
    return {
      open: !!(sp && sp.refreshToken),
      wishesClosed: !!settings.wishesClosed,
      history: (await this.load("history", [])).slice(0, 5),
      running: !!settings.running,
      eventName: settings.eventName || "",
      now: now && now.track
        ? {
            track: now.track,
            isPlaying: now.isPlaying,
            wishId: now.wishId || null,
            // Fortschritt: so viele Millisekunden waren zum Zeitpunkt "at" schon gespielt
            progressMs: Math.max(0, now.track.durationMs - Math.max(0, (now.endsAt || 0) - (now.isPlaying ? Date.now() : now.savedAt || Date.now()))),
            at: Date.now(),
          }
        : null,
      upNext: upNext ? { wishId: upNext.wishId, track: upNext.track } : null,
      queueTotal: queue.length,
      queue: (full ? queue : queue.slice(0, PUBLIC_QUEUE_MAX)).map((w) => ({ wishId: w.wishId, track: w.track, score: score(w), pinned: !!w.pinned })),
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

  // Speichert, was gerade läuft. Bei einem Songwechsel: Verlauf und 30-Minuten-Sperre eintragen,
  // und den vorgemerkten Wunsch als "läuft jetzt" markieren. Gibt den (evtl. geleerten) upNext zurück.
  async updateNow(pb) {
    const item = pb.item;
    const remaining = Math.max(0, item.duration_ms - pb.progress_ms);
    const prev = await this.load("now", null);
    let upNext = await this.load("upNext", null);
    let wishId = prev && prev.track && prev.track.id === item.id ? prev.wishId || null : null;
    if (upNext && upNext.track.id === item.id) {
      wishId = upNext.wishId;
      upNext = null;
      await this.save("upNext", null);
      // Falls der Wunsch zusätzlich noch in der Liste steht (z. B. durch Überspringen), dort entfernen
      const queue = await this.load("queue", []);
      const rest = queue.filter((w) => w.wishId !== wishId);
      if (rest.length !== queue.length) await this.save("queue", rest);
    }
    const nowTrack = toTrack(item);
    await this.save("now", { track: nowTrack, isPlaying: !!pb.is_playing, endsAt: Date.now() + remaining, savedAt: Date.now(), wishId });

    if (!prev || !prev.track || prev.track.id !== item.id) {
      const played = await this.load("played", {});
      played[baseKey(nowTrack)] = Date.now();
      for (const [k, at] of Object.entries(played)) if (Date.now() - at > 2 * REPLAY_BLOCK_MS) delete played[k];
      await this.save("played", played);
      // "Lief gerade": der vorherige Song kommt oben in die Liste
      if (prev && prev.track && !prev.skipped) {
        const history = await this.load("history", []);
        if (!history.length || history[0].id !== prev.track.id) {
          history.unshift(prev.track);
          await this.save("history", history.slice(0, 10));
        }
      }
    }
    return upNext;
  }

  // Wunsch an Spotify geben. Normal über die Warteschlange (weicher Übergang).
  // Stehen dort schon andere Songs (z. B. eine ganze Playlist), landet der Wunsch hinten.
  // Das merken wir und starten den Wunsch dann selbst ("direct").
  async sendWish(w) {
    const strays = await this.load("strays", {});
    for (const [u, at] of Object.entries(strays)) if (Date.now() - at > DAY_MS) delete strays[u];
    let direct = Object.keys(strays).length > 0; // Warteschlange war schon voll und ist es noch
    if (!direct) {
      await this.spotify("POST", `/me/player/queue?uri=${encodeURIComponent(w.track.uri)}`);
      try {
        const q = await this.spotify("GET", "/me/player/queue");
        const list = (q && q.queue) || [];
        const idx = list.findIndex((t) => t && t.uri === w.track.uri);
        if (list.length && idx !== 0) {
          direct = true;
          strays[w.track.uri] = Date.now(); // dieser Eintrag steckt jetzt hinten in Spotify fest
        }
      } catch (e) {
        // Wenn das Nachschauen nicht klappt, bleibt es beim normalen Weg
      }
    }
    await this.save("strays", strays);
    const upNext = { wishId: w.wishId, track: w.track, sentAt: Date.now(), direct };
    await this.save("upNext", upNext);
    return upNext;
  }

  async playDirect(upNext) {
    await this.spotify("PUT", "/me/player/play", { uris: [upNext.track.uri] });
    upNext.played = true;
    await this.save("upNext", upNext);
  }

  // Vergleichswert ohne die laufende Uhrzeit, damit nur echte Änderungen gesendet werden
  async stateKey() {
    const st = await this.publicState();
    if (st.now) {
      delete st.now.progressMs;
      delete st.now.at;
    }
    return JSON.stringify(st);
  }

  async tick() {
    const pb = await this.spotify("GET", "/me/player?additional_types=track");
    let upNext = await this.load("upNext", null);
    let queue = await this.load("queue", []);
    const before = await this.stateKey();

    // Datenschutz: Wünsche älter als 24 Stunden entfernen
    const fresh = queue.filter((w) => Date.now() - w.at < DAY_MS);
    if (fresh.length !== queue.length) {
      queue = fresh;
      await this.save("queue", queue);
    }

    if (!pb || !pb.item) {
      await this.save("now", null);
      if ((await this.stateKey()) !== before) await this.broadcast();
      return 20000;
    }

    const remaining = Math.max(0, pb.item.duration_ms - pb.progress_ms);
    upNext = await this.updateNow(pb);
    queue = await this.load("queue", []);
    if (upNext && Date.now() - upNext.sentAt > upNext.track.durationMs + 5 * 60 * 1000) {
      upNext = null;
      await this.save("upNext", null);
    }

    // Ein Wunsch, der früher in die volle Spotify-Warteschlange gerutscht ist, taucht jetzt auf: überspringen
    const strays = await this.load("strays", {});
    const nowSaved = await this.load("now", null);
    if (strays[pb.item.uri] && !(nowSaved && nowSaved.wishId) && pb.progress_ms < 15000) {
      delete strays[pb.item.uri];
      await this.save("strays", strays);
      // nicht unter "Lief gerade" eintragen
      const cur = await this.load("now", null);
      if (cur) await this.save("now", Object.assign(cur, { skipped: true }));
      await this.spotify("POST", "/me/player/next");
      await this.broadcast();
      return 2500;
    }

    let next;
    if (!pb.is_playing) {
      next = 15000;
    } else if (upNext && upNext.direct && !upNext.played) {
      // Spotify-Warteschlange ist voll: Wunsch kurz vor Songende selbst starten
      if (remaining <= 2000) {
        await this.playDirect(upNext);
        next = 3000;
      } else {
        next = Math.min(remaining - 1500, 60000);
      }
    } else if (queue.length && !upNext && remaining <= LEAD_MS) {
      sortQueue(queue);
      const w = queue.shift(); // meiste Stimmen
      await this.save("queue", queue);
      upNext = await this.sendWish(w);
      next = upNext.direct ? Math.max(remaining - 1500, 200) : remaining + 3000;
    } else if (queue.length && !upNext) {
      next = Math.min(remaining - LEAD_MS, 60000);
    } else {
      next = Math.min(remaining + 2000, 60000);
    }

    if ((await this.stateKey()) !== before) await this.broadcast();
    return next;
  }
}

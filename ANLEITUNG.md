# DaRo VT Musikwünsche: Einrichtung (Stufe 1)

Am Ende hast du:
- musik.darovt.de: Gäste suchen und wünschen
- musik.darovt.de/admin.html: dein Admin-Bereich mit Passwort
- Wünsche laufen automatisch, sonst läuft die Ersatz-Playlist

Dauer: etwa 45 Minuten. Alles kostenlos.

## Teil A: Programme und Konten

1. Node.js installieren: nodejs.org, Version „LTS“ laden und mit allen Standard-Einstellungen installieren.
2. Konto bei cloudflare.com anlegen (Sign up, Free reicht) und die Bestätigungs-Mail anklicken.
3. In Cloudflare links auf „Workers & Pages“ gehen. Falls du nach einer Subdomain gefragt wirst, nimm zum Beispiel `daro`. Deine Backend-Adresse wird dann `https://daro-musik.daro.workers.dev`.
4. Die ZIP-Datei entpacken, zum Beispiel nach `C:\Projekte\daro-musik`.

## Teil B: Backend hochladen

1. Im Ordner `daro-musik\worker` oben in die Adresszeile des Explorers klicken, `powershell` eintippen, Enter.
2. Eingeben: `npm install` (dauert ca. 1 Minute)
3. Eingeben: `npx wrangler login`. Im Browser auf „Allow“ klicken.
4. Eingeben: `npx wrangler deploy`
5. Am Ende steht eine Adresse wie `https://daro-musik.daro.workers.dev`. Die notierst du dir, das ist ab jetzt deine **Backend-Adresse**.
6. Backend-Adresse im Browser öffnen. Da muss stehen: „DaRo VT Musikwünsche Backend läuft.“

## Teil C: Spotify-App anlegen

1. developer.spotify.com/dashboard öffnen und mit deinem Premium-Konto anmelden.
2. „Create app“ anklicken und ausfüllen:
   - App name: `DaRo Musikwünsche`
   - App description: `Musikwünsche für meine Veranstaltungen`
   - Website: `https://musik.darovt.de`
   - Redirect URI: deine Backend-Adresse plus `/callback`, zum Beispiel `https://daro-musik.daro.workers.dev/callback`, dann auf „Add“
   - Bei „Which API/SDKs“: Haken bei „Web API“
   - Nutzungsbedingungen anhaken, „Save“
3. In der App auf „Settings“. Dort stehen die **Client ID** und unter „View client secret“ das **Client Secret**.

## Teil D: Geheime Werte ins Backend

Wieder in PowerShell im Ordner `worker`. Nach jedem Befehl fragt er nach dem Wert: einfügen (Rechtsklick) und Enter.

1. `npx wrangler secret put SPOTIFY_CLIENT_ID` und die Client ID einfügen
2. `npx wrangler secret put SPOTIFY_CLIENT_SECRET` und das Client Secret einfügen
3. `npx wrangler secret put ADMIN_PASSWORD` und dir ein Admin-Passwort ausdenken

Diese Werte landen nur bei Cloudflare, nie bei GitHub.

## Teil E: Gäste-Seite auf GitHub

1. Die Datei `docs\config.js` mit dem Editor öffnen und `https://daro-musik.XXXX.workers.dev` durch deine Backend-Adresse ersetzen. Speichern.
2. Auf github.com: „New repository“, Name `daro-musik`, **Public**, „Create repository“.
3. „uploading an existing file“ anklicken.
4. Aus dem Ordner `daro-musik` diese Sachen ins Browserfenster ziehen:
   - Ordner `docs`
   - Ordner `worker` (vorher darin den Ordner `node_modules` und, falls da, `.wrangler` löschen. Die sind riesig und werden nicht gebraucht.)
   - `ANLEITUNG.md`
   - `.gitignore` (falls du ihn nicht siehst, egal)
5. Unten „Commit changes“.
6. Im Repo: „Settings“, links „Pages“.
7. Bei „Branch“: `main` und Ordner `/docs` auswählen, „Save“.
8. Bei „Custom domain“: `musik.darovt.de` eintragen, „Save“.

## Teil F: Subdomain bei INWX

Genauso wie bei rechnung.darovt.de:

1. Bei INWX einloggen, Nameserver/DNS von darovt.de öffnen.
2. Neuen Eintrag anlegen:
   - Typ: `CNAME`
   - Name: `musik`
   - Ziel: `davidappschule.github.io`
3. Speichern und 10 bis 30 Minuten warten.
4. Bei GitHub unter Settings, Pages den Haken „Enforce HTTPS“ setzen, sobald er anklickbar ist.

## Teil G: Erster Test

1. Tablet: Spotify-App öffnen und kurz irgendeinen Song anspielen (damit es als Gerät aktiv ist).
2. Tablet, Spotify: Einstellungen, Wiedergabe, „Crossfade“ einschalten, zum Beispiel 5 Sekunden.
3. Handy oder PC: `musik.darovt.de/admin.html` öffnen und mit deinem Admin-Passwort anmelden.
4. „Mit Spotify verbinden“, dann bei Spotify zustimmen. Danach steht da „Spotify ist verbunden“.
5. In Spotify bei deiner Ersatz-Playlist auf „Teilen“, „Link kopieren“. Den Link im Admin einfügen und „Speichern“ antippen.
6. „Party starten“: Auf dem Tablet startet die Ersatz-Playlist.
7. Mit einem anderen Handy `musik.darovt.de` öffnen, einen Song suchen und auf „Wünschen“ tippen.
8. Etwa 20 Sekunden vor Ende des laufenden Songs wird dein Wunsch an Spotify gegeben und läuft danach.

## Wenn was nicht klappt

- **„Kein Spotify-Gerät gefunden“:** Spotify auf dem Tablet öffnen und kurz etwas abspielen, dann nochmal „Party starten“.
- **Spotify-Fehler 403:** Im Spotify-Dashboard in der App unter „User Management“ deinen Namen und die E-Mail deines Spotify-Kontos eintragen.
- **Ersatz-Playlist startet nicht:** Nimm eine eigene Playlist. Bei Playlists von Spotify selbst (zum Beispiel „Top Hits Deutschland“) sperrt Spotify oft den Zugriff.
- **Gäste-Seite zeigt „noch geschlossen“:** Spotify ist nicht verbunden, also Teil G Schritt 4 wiederholen.
- **Fehler im Admin unter „Letzter Fehler“:** Den Text abfotografieren und mir schicken.

## Regeln in dieser Version

- Höchstens 5 offene Wünsche pro Handy
- 2 Minuten Pause zwischen zwei Wünschen
- Ein Song, der schon auf der Liste steht, kann nicht nochmal gewünscht werden (ab Stufe 2 zählt das als Stimme)
- Reihenfolge: wer zuerst wünscht, kommt zuerst dran (ab Stufe 2 nach Stimmen)

## Später Code ändern

1. Neue Dateien von mir in den Ordner kopieren.
2. Backend: im Ordner `worker` den Befehl `npx wrangler deploy` ausführen.
3. Seiten: geänderte Dateien bei GitHub hochladen („Add file“, „Upload files“).

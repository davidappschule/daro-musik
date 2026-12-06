# DaRo VT Musikwünsche

## Adressen

- Gäste: https://musik.darovt.de
- Admin: https://musik.darovt.de/admin.html
- Backend prüfen: https://daro-musik.david-rottschaefer.workers.dev/api/version

## Aufbau

- Hauptordner: die Webseite (GitHub Pages, musik.darovt.de)
- Ordner `worker`: das Backend (Cloudflare Worker `daro-musik`)

Wird in diesem Repo etwas geändert, passiert der Rest automatisch:

1. GitHub Pages veröffentlicht die Webseite neu (1 bis 2 Minuten)
2. Cloudflare lädt das Backend aus dem Ordner `worker` neu hoch

Geheime Werte (Spotify Client ID, Spotify Client Secret, Admin-Passwort) liegen nur bei Cloudflare, nie in diesem Repo.

## Vor jeder Veranstaltung

1. Tablet: Spotify mit dem Veranstaltungs-Konto öffnen, kurz einen Song anspielen
2. Spotify auf dem Tablet: Einstellungen, Wiedergabe, Crossfade an
3. Admin öffnen und anmelden
4. Kein roter Warnbalken? Sonst zuerst die Meldung lösen
5. Bei „Veranstaltung“ einen Namen eingeben und „Neue Veranstaltung starten“ tippen
6. Ersatz-Playlist prüfen, bei Bedarf Kunden-Playlist laden
7. „Party starten“ tippen
8. „QR-Code groß zeigen“ für die Gäste

## Admin-Passwort ändern

Im Ordner `worker` das `cmd`-Fenster öffnen und `npx wrangler secret put ADMIN_PASSWORD` eingeben.

## Wenn etwas nicht klappt

- **Kein Spotify-Gerät gefunden:** Spotify auf dem Tablet öffnen und kurz etwas abspielen
- **Spotify-Fehler 403:** Im Spotify-Dashboard unter „User Management“ die E-Mail des Spotify-Kontos eintragen
- **Playlist lässt sich nicht laden:** Playlist in Spotify kopieren (drei Punkte, Zu anderer Playlist hinzufügen, Neue Playlist) und den Link der Kopie nehmen
- **Admin gesperrt:** Nach 10 falschen Passwörtern ist der Admin 15 Minuten gesperrt. Mit mobilen Daten statt WLAN geht es sofort wieder.

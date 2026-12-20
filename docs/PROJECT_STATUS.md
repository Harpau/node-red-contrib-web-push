# Projektstatus

Stand: 2026-12-20, Version 0.1.0 (unveroeffentlicht).

## Entscheidungen

- Standard-Web-Push mit VAPID statt proprietaerer Dienste: keine Konten, API-Schluessel oder Apps noetig. Die Zustellung laeuft zwangslaeufig ueber den Push-Dienst des jeweiligen Browserherstellers; Inhalte sind Ende-zu-Ende-verschluesselt.
- Bibliothek `web-push` 4.x (web-push-libs, Mozilla). Sie ist ESM-only und wird per dynamischem `import()` geladen.
- Payload im Declarative-Web-Push-Format (WebKit), damit Safari 18.4+ ohne Service Worker anzeigen kann; der mitgelieferte Service Worker verarbeitet dasselbe Format fuer alle anderen Browser.
- Subscriptions als JSON-Datei je Config-Node im Node-RED-userDir, atomar geschrieben, Modus 0600.

## Testnachweise

- `npm test`: Unit-Tests fuer Validierung, Store, Payload, alle drei Nodes sowie ein Integrationstest mit echter `web-push`-Bibliothek (VAPID-Signatur geprueft, Payload mit `http_ece` entschluesselt).
- Lokaler Praxistest mit Node-RED 5.0.12: Nodes laden, Seite/Service Worker/Manifest werden ausgeliefert, Subscription wird gespeichert, Versand an einen lokalen Test-Push-Dienst.

## Offen

- Praxistest mit echten Geraeten (Android/Chrome, Desktop, iPhone als Home-Bildschirm-App) ueber HTTPS.
- PNG-Icons fuer den iOS-Home-Bildschirm (derzeit nur SVG).
- GitHub-Repository anlegen, erster Push, npm-Publish: jeweils nur nach Freigabe.

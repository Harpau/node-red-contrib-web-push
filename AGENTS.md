# AGENTS.md

## Einstieg fuer neue Chats

- Zuerst [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) lesen: Stand, Entscheidungen, Testnachweise und deren Grenzen.
- Danach `git status --short --branch`, `git log -5 --oneline`, `package.json` und `CHANGELOG.md` pruefen. Lokale Aenderungen nicht ueberschreiben.
- README.md beschreibt das oeffentliche Verhalten; diese Datei beschreibt die Arbeitsregeln.

## Projektziel

Eigenstaendiges Node-RED npm-Paket fuer selbst gehostete Web-Push-Benachrichtigungen (RFC 8030, RFC 8291, VAPID RFC 8292) ohne Konten, API-Schluessel oder Apps von Drittanbietern. Empfaenger sind Browser sowie iOS/iPadOS-Web-Apps auf dem Home-Bildschirm (ab 16.4).

## Paket

- GitHub-Repository: Harpau/node-red-contrib-web-push
- npm-Paketname: @compeso/node-red-contrib-web-push
- Internes Node-RED-Typpraefix: web-push
- Interne Typen: `web-push config`, `web-push subscribe`, `web-push send`
- Palette-Labels: `web push config`, `web push subscribe`, `web push send`

## Architektur

- `lib/push-client.js`: einziger Zugriff auf die ESM-Bibliothek `web-push` (dynamischer Import). Unterscheidet Fehler auf diesem Rechner (`LocalSendError`, nichts wurde gesendet) von Antworten und Netzwerkfehlern der Push-Dienste.
- `lib/vapid.js`: Pruefung von Subject und Schluesselpaar (auch auf Zusammengehoerigkeit), Bereinigung eingefuegter Schluessel.
- `lib/subscriptions.js`: Pruefung eingehender Subscriptions, Allowlist der Push-Dienste.
- `lib/subscription-store.js`: JSON-Datei je Config-Node unter `<userDir>/web-push/`. Ein Auffrischen oder Ersetzen behaelt, was die Anfrage nicht mitbringt (Geraetename). Eine Datei, die sich nicht als Store lesen laesst, wird nach `<datei>.broken-<zeit>` umbenannt.
- `lib/notification.js`: Payload im Declarative-Web-Push-Format, TTL/Urgency/Topic. Die Zahl am App-Symbol steht als `app_badge` in `notification` (Safari 18.4 bis 18.6) und daneben (ab Safari 26).
- `lib/client-assets.js`: Seite, Service Worker, Manifest und Icons der Subscribe-App. `short_name` im Manifest ist der volle App title, weil iOS ihn unveraendert als Namen fuer den Home-Bildschirm vorschlaegt; nicht automatisch kuerzen. Das Icon fuer den iOS-Home-Bildschirm (`apple-touch-icon`) steht als Data-URL in der Seite, weil iOS Icons ohne Cookies und HTTP-Anmeldung laedt; nicht durch eine Adresse ersetzen.
- `lib/icons/`: Zeichnung `icon.svg` und die daraus erzeugten PNG-Dateien. Nach jeder Aenderung an `icon.svg` `npm run icons` ausfuehren und die PNG-Dateien mit einchecken. `scripts/render-icons.js` braucht dafuer Playwright mit Chromium; beides ist keine Abhaengigkeit des Pakets, und der Ordner `scripts/` wird nicht ausgeliefert. `test/icons.test.js` schlaegt fehl, solange die PNG-Dateien nicht zur aktuellen Zeichnung gehoeren.
- `lib/http-routes.js`: Pfadpruefung, Body-Parsing mit Groessenlimit, Pruefung von Content-Type und Herkunft der POST-Anfragen, `httpNodeMiddleware`, Entfernen der Routen beim Schliessen.
- `lib/registration-guard.js`: Anmeldecode, Pause nach falschen Codes, Limit fuer neue Anmeldungen pro Stunde.

## Nachrichtenregeln

- `web-push send` gibt die urspruengliche `msg` weiter und ergaenzt nur `msg.webPush`.
- Ausgang 1: mindestens ein Push-Dienst hat angenommen. Ausgang 2: keiner hat angenommen oder die Eingabe war ungueltig.
- Abgelaufene Subscriptions (HTTP 404/410) werden bei Ziel "alle" aus dem Store entfernt und immer in `msg.webPush.expired` gemeldet.
- Fehlertexte, die mit `push service` beginnen, stehen nur fuer den Weg zum Push-Dienst oder dessen Antwort. Fehler auf diesem Rechner heissen anders, und ihre Ursache steht als Fehler im Node-RED-Log. Ungueltige Eingaben eines Flows (`msg.payload`, `msg.subscription`) werden nur in `msg.webPush` gemeldet, nicht im Log.
- Der Status des Send-Nodes zeigt das Ergebnis der letzten Nachricht mit Tag und Uhrzeit im Format des Node-RED-Logs (`20 Dec 14:32:05`), keine Summen seit dem Deploy.

## Sicherheitsregeln

- Der VAPID-Private-Key wird nur als Node-RED-Credential gespeichert und erscheint nie in `msg`, Status, Logs oder Fehlermeldungen.
- Subscription-Endpunkte sind nicht vertrauenswuerdig: nur `https`, ohne Zugangsdaten in der URL und standardmaessig nur bekannte Push-Dienste (Schutz vor SSRF). Die Allowlist nicht ohne neuen Auftrag lockern. `jmt17.google.com` (Chrome Beta, Dev und Canary) steht seit 0.3.0 mit ausdruecklichem Auftrag darauf, als exakter Name ohne Subdomains.
- Ergebnisse und Fehler nennen nur den Host des Endpunkts, nicht die volle URL. Ausnahme: `msg.webPush.expired`, damit Flows ihre eigenen Listen bereinigen koennen.
- Logzeilen zu Sendefehlern auf diesem Rechner ersetzen Schluesselmaterial und Endpunkte durch `[redacted]`. Logzeilen zu Speicherfehlern geben nur Dateisystemfehler im Wortlaut wieder (Aufruf und Pfad), alles andere nur der Art nach, damit kein Dateiinhalt ins Log geraet.
- Die Subscribe-App wird mit restriktiver Content-Security-Policy ausgeliefert: nur die eigene Herkunft, kein Inline-Skript, Bilder zusaetzlich als Data-URL (seit 0.4.0, fuer das eingebettete iOS-Icon). Die Policy nicht ohne neuen Auftrag weiter oeffnen. Konfigurationswerte werden HTML- bzw. JSON-sicher eingebettet.
- Der Anmeldecode des Subscribe-Nodes wird nur als Node-RED-Credential gespeichert und erscheint nie in `msg`, Status, Logs, Fehlermeldungen oder der ausgelieferten Seite. Kuerzer als 8 Zeichen wird er abgelehnt.
- Neue Geraete brauchen den Anmeldecode (falls gesetzt) und zaehlen gegen das Stundenlimit. Bekannte Geraete weisen sich ueber ihren Endpunkt im Store aus und duerfen ihren Eintrag ohne Code auffrischen oder ersetzen.
- Die POST-Routen der Subscribe-App nehmen nur `application/json` bis 8 KB an, und nur von der eigenen Seite (`Sec-Fetch-Site`, ersatzweise `Origin` gegen die Hosts der Anfrage). Diese Pruefungen nicht ohne neuen Auftrag lockern.
- Alle Routen der Subscribe-App laufen durch `httpNodeMiddleware`, wie beim HTTP-In-Node.
- Keine echten Schluessel, Endpunkte oder privaten Hosts in Tests, Beispielen oder Dokumentation.

## Nicht-Ziele

- Keine proprietaeren Push-Dienste mit Konto (FCM-Server-Key, APNs-Zertifikat, OneSignal, Pushover usw.).
- Keine Benutzerverwaltung. Der Anmeldecode ist ein gemeinsames Geheimnis fuer alle neuen Geraete; weitergehender Zugriffsschutz der Subscribe-Seite ueber `httpNodeAuth`, `httpNodeMiddleware` oder Reverse Proxy.
- Kein npm publish, kein GitHub-Push und keine Veroeffentlichung auf flows.nodered.org ohne ausdrueckliche menschliche Freigabe.

## Versions- und Kompatibilitaetsregeln

- Node.js-Mindestversion: >=22.0.0
- Node-RED-Mindestversion: >=4.0.0
- Versionen in package.json und package-lock.json muessen uebereinstimmen.
- Keine neuen produktiven Abhaengigkeiten ohne vorherige Begruendung.

## Testregeln

Vor jedem groesseren Abschluss ausfuehren:

```bash
npm install
npm test
npm run pack:check
```

Dieselben Pruefungen laufen in GitHub Actions (`.github/workflows/ci.yml`) mit `npm ci`, `npm test`, `npm audit --audit-level=moderate` und `npm run pack:check` auf Node.js 22, 24 und 26. Ein gruener CI-Lauf ersetzt keinen Praxistest mit echten Geraeten.

Bei Aenderungen an den HTTP-Routen oder am Subscribe-Node zusaetzlich mit echtem Node-RED testen:

```bash
npm install --no-save node-red
npm run test:integration
```

Diese Tests (`test/integration/`) starten Node-RED mit dem Paket und pruefen, was die Unit-Tests mit ihrem Node-RED-Nachbau nicht zeigen koennen: den Body-Parser des Editors, `httpNodeMiddleware` und die Antworten der Anmelde-Routen. Ohne installiertes Node-RED werden sie uebersprungen; `NODE_RED_PATH` kann auf den Ordner eines anderswo installierten `node-red`-Pakets zeigen. Node-RED ist bewusst keine devDependency, damit `npm ci` und `npm audit` schlank bleiben. In GitHub Actions laufen sie im Job `integration` mit Node-RED 4 und 5.

Das Skript der Anmeldeseite wird in `test/client-app.test.js` gegen das echte Seitenmarkup ausgefuehrt, der Service Worker in `test/service-worker.test.js`, jeweils mit Stellvertretern fuer die Browser-Objekte. Das ersetzt keinen Test im Browser.

Der Editor-Code in den `.html`-Dateien der Nodes (zum Beispiel die Rueckfrage vor neuen VAPID-Schluesseln) laeuft in keinem automatischen Test. Aenderungen daran im echten Editor pruefen.

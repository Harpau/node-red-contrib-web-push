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
- Interne Typen: `web-push config`, `web-push subscribe`, `web-push send`, `web-push devices`
- Palette-Labels: `web push config`, `web push subscribe`, `web push send`, `web push devices`

## Architektur

- `lib/push-client.js`: einziger Zugriff auf die ESM-Bibliothek `web-push` (dynamischer Import). Unterscheidet Fehler auf diesem Rechner (`LocalSendError`, nichts wurde gesendet) von Antworten und Netzwerkfehlern der Push-Dienste.
- `lib/vapid.js`: Pruefung von Subject und Schluesselpaar (auch auf Zusammengehoerigkeit), Bereinigung eingefuegter Schluessel.
- `lib/subscriptions.js`: Pruefung eingehender Subscriptions, Allowlist der Push-Dienste.
- `lib/subscription-store.js`: JSON-Datei je Config-Node unter `<userDir>/web-push/`. Ein Eintrag traegt neben dem, was das Geraet gesendet hat (Endpunkt, Schluessel, Name, App-URL), was diese Seite ueber es weiss: eine `id` (16 Hex-Zeichen), die Sperre (`blocked`) und die Zustellzeiten (`lastSuccessAt`, `failures`, `lastFailureAt`, `lastError`). Nichts davon kann ein Geraet setzen. Ein Auffrischen oder Ersetzen behaelt, was die Anfrage nicht mitbringt (Geraetename), dazu `id` und Sperre. Aenderungen an Geraeten werden sofort geschrieben und den Zuhoerern gemeldet (`onChange`); Zustellzeiten allein warten bis zu 30 Sekunden und werden spaetestens beim Schliessen des Config-Nodes geschrieben (`close`). Eine Datei, die sich nicht als Store lesen laesst, wird nach `<datei>.broken-<zeit>` umbenannt.
- `lib/devices.js`: die Sicht auf ein Geraet fuer Listen (ohne Schluessel und Endpunkt) und die Auswahl von Geraeten per Name oder `id` (`msg.devices`, Feld **Devices**).
- `lib/delivery.js`: eine Benachrichtigung an ein Abo, benutzt vom Send-Node und von der Testnachricht der Geraeteliste. Fehlertexte fuer `msg.webPush`, Schwaerzen fuer das Log.
- `lib/log-time.js`: Tag und Uhrzeit im Format des Node-RED-Logs fuer Statustexte und die Testnachricht.
- `lib/notification.js`: Payload im Declarative-Web-Push-Format, TTL/Urgency/Topic. Die Zahl am App-Symbol steht als `app_badge` in `notification` (Safari 18.4 bis 18.6) und daneben (ab Safari 26).
- `lib/client-assets.js`: Seite, Service Worker, Manifest und Icons der Subscribe-App. Die Seite vergleicht den Schluessel ihres Abos mit dem aktuellen VAPID-Schluessel und meldet das Geraet nach einem Schluesselwechsel selbst neu an; den alten Endpunkt merkt sie sich bis zur Antwort des Servers (`localStorage`), damit der Eintrag samt Name uebernommen wird. `short_name` im Manifest ist der volle App title, weil iOS ihn unveraendert als Namen fuer den Home-Bildschirm vorschlaegt; nicht automatisch kuerzen. Das Icon fuer den iOS-Home-Bildschirm (`apple-touch-icon`) steht als Data-URL in der Seite, weil iOS Icons ohne Cookies und HTTP-Anmeldung laedt; nicht durch eine Adresse ersetzen.
- `lib/icons/`: Zeichnung `icon.svg` und die daraus erzeugten PNG-Dateien. Nach jeder Aenderung an `icon.svg` `npm run icons` ausfuehren und die PNG-Dateien mit einchecken. `scripts/render-icons.js` braucht dafuer Playwright mit Chromium; beides ist keine Abhaengigkeit des Pakets, und der Ordner `scripts/` wird nicht ausgeliefert. `test/icons.test.js` schlaegt fehl, solange die PNG-Dateien nicht zur aktuellen Zeichnung gehoeren.
- `lib/http-routes.js`: Pfadpruefung, Body-Parsing mit Groessenlimit, Pruefung von Content-Type und Herkunft der POST-Anfragen, `httpNodeMiddleware`, Entfernen der Routen beim Schliessen.
- `lib/registration-guard.js`: Anmeldecode, Pause nach falschen Codes, Limit fuer neue Anmeldungen pro Stunde.
- `nodes/web-push-config.js`: neben dem Config-Node die Routen des Editors: `POST /web-push/vapid-keys` sowie die Geraeteliste unter `/webpush-admin/:config/devices` (lesen) und `/webpush-admin/:config/devices/:device/:action` (umbenennen, sperren, entsperren, entfernen, Testnachricht). Die Oberflaeche dazu steht in `nodes/web-push-config.html`.
- `nodes/web-push-devices.js`: dieselbe Geraeteliste fuer Flows.
- `nodes/locales/<sprache>/`: alle Texte des Editors, je Node eine Katalogdatei `<node>.json` (Feldnamen, Hinweise unter den Feldern, Texte der Geraeteliste, Namen der Ausgaenge) und eine Hilfedatei `<node>.html`. Sprachen: `en-US` und `de`; jede andere Sprache des Editors bekommt `en-US`. Node-RED findet die Dateien ueber den Dateinamen des Nodes und benennt den Namensraum eines Katalogs nach Paket und Node-Typ. Die Hilfe steht nur hier: In der `.html`-Datei eines Nodes gaelte sie als `en-US`-Hilfe und wuerde die Sprachdateien verdecken.

## Nachrichtenregeln

- `web-push send` gibt die urspruengliche `msg` weiter und ergaenzt nur `msg.webPush`.
- Ausgang 1: mindestens ein Push-Dienst hat angenommen. Ausgang 2: keiner hat angenommen oder die Eingabe war ungueltig.
- Abgelaufene Subscriptions (HTTP 404/410) werden bei den Zielen "alle Geraete" und "Geraete per Name" aus dem Store entfernt und immer in `msg.webPush.expired` gemeldet.
- `msg.devices` wird nur beim Ziel "Geraete per Name" gelesen und ersetzt dort das Feld **Devices**. Eine leere oder ungueltige Auswahl ist ein Fehler und bedeutet nie "alle Geraete". Namen, die auf kein Geraet passen, stehen in `msg.webPush.unknown`.
- `msg.pushOptions` ersetzt TTL, Urgency und Topic fuer eine Nachricht. Unbekannte Schluessel sind ein Fehler.
- Gesperrte Geraete erhalten nichts und erscheinen nicht in `msg.webPush.results`. Der Subscribe-Node sendet fuer sie keine Nachricht.
- `web-push devices` gibt die `msg` mit der Geraeteliste in `msg.payload` und `msg.webPush = { action, unknown }` weiter. Fehler meldet er ueber `done(text)`, damit ein Catch-Node sie auffaengt; die Nachricht geht dann nicht weiter.
- Ereignisse des Subscribe-Nodes tragen `msg.payload.id`. `unsubscribed` traegt `msg.subscription`, wie es gespeichert war, und `updated` traegt `msg.replaces` (alter Endpunkt), wenn ein Geraet mit neuem Abo kam.
- Fehlertexte, die mit `push service` beginnen, stehen nur fuer den Weg zum Push-Dienst oder dessen Antwort. Fehler auf diesem Rechner heissen anders, und ihre Ursache steht als Fehler im Node-RED-Log. Ungueltige Eingaben eines Flows (`msg.payload`, `msg.subscription`) werden nur in `msg.webPush` gemeldet, nicht im Log.
- Der Status des Send-Nodes und des Devices-Nodes zeigt das Ergebnis der letzten Nachricht mit Tag und Uhrzeit im Format des Node-RED-Logs (`20 Dec 14:32:05`), keine Summen seit dem Deploy.

## Textregeln

- Jeder Text des Editors steht in beiden Sprachen, mit denselben Schluesseln, Platzhaltern und Code-Begriffen. Neue Texte in `en-US` und `de` zugleich anlegen; `test/locales.test.js` prueft das ohne Editor.
- Laufzeittexte bleiben in jeder Sprache englisch: Status der Nodes, `msg.webPush`, Fehlertexte, Logzeilen und die Testnachricht. Flows werten sie aus. Hilfe und README sagen das.
- Palette-Labels, Node-Namen und Begriffe des Protokolls (Subject, Tag, TTL, Urgency, Topic, Config) werden nicht uebersetzt. Die Liste der gleichlautenden Texte steht in `test/locales.test.js` (`SAME_IN_EVERY_LANGUAGE`).
- Deutsche Texte sind unpersoenlich (kein du oder Sie) und benutzen die Begriffe von Node-RED: Uebernahme (deploy), Konfigurations-Node, Credentials, Einstellungsdatei, in der Hilfe Eigenschaften, Eingangsdaten, Ausgangsdaten und Details.
- Die Hilfe nennt ein Feld so, wie der Dialog derselben Sprache es beschriftet. Code-Begriffe der Hilfe haben hoechstens 32 Zeichen und Eigenschaftsnamen hoechstens 24: Die Hilfe-Seitenleiste bricht beides nicht um und schneidet es bei ihrer ueblichen Breite sonst ab.
- Hinweise unter den Feldern tragen die Klasse `web-push-hint`. Ihre Regel steht gleichlautend in allen vier `.html`-Dateien der Nodes, weil Node-RED keine gemeinsame Stildatei fuer Nodes kennt.
- Die Geraeteliste uebersetzt die Antworten des Servers, die sie voraussichtlich zeigt (`serverError` in `nodes/web-push-config.html`). Aendert sich ein solcher Text in `nodes/web-push-config.js`, beide Stellen aendern.
- Die README bleibt englisch. Ihr Abschnitt **Languages** nennt die deutschen Feldnamen; die Tabelle muss zu den Katalogen passen.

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
- Geraetelisten (Route des Editors, `web-push devices`, `msg.webPush.results`) enthalten nie Schluessel oder Endpunkte, nur den Host des Push-Dienstes.
- Geraetenamen stammen von den Geraeten. Der Editor setzt sie nur als Text ein (`.text()`), nie als HTML. Ein Name ist keine Identitaet: Jedes Geraet kann jeden Namen waehlen. Ein Text in der Form einer `id` waehlt deshalb nur per `id`, nie per Name.
- Die Uebersetzungsbibliothek des Editors (i18next) bekommt nie einen Wert wie einen Geraetenamen oder einen Fehlertext. Sie durchsucht Werte nach ihrer eigenen Syntax (`__name__`, `$t(...)`), und die Version in Node-RED 4.0 setzt dann an der falschen Stelle ein. Platzhalter fuellt der Editor-Code deshalb selbst in einem Durchgang (`tr` in `nodes/web-push-config.html`) und reicht der Bibliothek nur die Platzhalter durch.
- Die Routen der Geraeteliste verlangen `web-push.read` (lesen) und `web-push.write` (aendern, Testnachricht). Die Schreib-Route nimmt wie die Subscribe-App nur `application/json` von der eigenen Seite an, weil Node-RED vor 4.1.20 die Herkunft von Anfragen an die Editor-API nicht prueft. Diese Pruefungen nicht ohne neuen Auftrag lockern.
- Der Pfad der Geraeteliste (`/webpush-admin`) enthaelt den Standardpfad der Anmeldeseite (`/web-push`) nicht, damit eine Proxy-Regel fuer die Anmeldeseite die Editor-Routen nicht mit oeffnet. Nicht umbenennen.
- Eine Sperre heben nur die Geraeteliste und der Devices-Node auf. Ein gesperrtes Geraet loest sie weder durch Abmelden noch durch ein erneuertes Abo, und wer den Platz eines gesperrten Eintrags einnimmt, ist ebenfalls gesperrt.
- Keine echten Schluessel, Endpunkte oder privaten Hosts in Tests, Beispielen oder Dokumentation.

## Nicht-Ziele

- Keine proprietaeren Push-Dienste mit Konto (FCM-Server-Key, APNs-Zertifikat, OneSignal, Pushover usw.).
- Keine Benutzerverwaltung. Der Anmeldecode ist ein gemeinsames Geheimnis fuer alle neuen Geraete; weitergehender Zugriffsschutz der Subscribe-Seite ueber `httpNodeAuth`, `httpNodeMiddleware` oder Reverse Proxy. Sperren haelt ein Abo fern, keine Person: Wer den Anmeldecode kennt, kann sich als neues Geraet anmelden.
- Keine Gruppenverwaltung. Eine Gruppe ist eine Liste von Namen oder ein Name, den mehrere Geraete tragen.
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

Bei Aenderungen an den HTTP-Routen, am Subscribe-Node, an der Geraeteliste, am Devices-Node oder an den Sprachdateien zusaetzlich mit echtem Node-RED testen:

```bash
npm install --no-save node-red
npm run test:integration
```

Diese Tests (`test/integration/`) starten Node-RED mit dem Paket und pruefen, was die Unit-Tests mit ihrem Node-RED-Nachbau nicht zeigen koennen: den Body-Parser des Editors, `httpNodeMiddleware`, die Antworten der Anmelde-Routen, die Rechte der Geraeteliste (`adminAuth`), Devices-Node und Send-Node in einem Flow, die Auslieferung von Katalogen und Hilfe je Sprache sowie die Adresse der Anmeldeseite unter `httpNodeRoot`. Sie senden nichts an Push-Dienste: Die Testnachricht rufen sie nur fuer gesperrte Geraete oder ohne Schreibrecht auf. Der Flow dieser Tests liegt unter `/test-flow/...`, weil die Editor-API den Pfad `/flow/:id` belegt. Ohne installiertes Node-RED werden sie uebersprungen; `NODE_RED_PATH` kann auf den Ordner eines anderswo installierten `node-red`-Pakets zeigen. Node-RED ist bewusst keine devDependency, damit `npm ci` und `npm audit` schlank bleiben. In GitHub Actions laufen sie im Job `integration` mit Node-RED 4 und 5.

Das Skript der Anmeldeseite wird in `test/client-app.test.js` gegen das echte Seitenmarkup ausgefuehrt, der Service Worker in `test/service-worker.test.js`, jeweils mit Stellvertretern fuer die Browser-Objekte. Das ersetzt keinen Test im Browser.

`test/locales.test.js` prueft die Sprachdateien ohne Editor: gleiche Schluessel, Platzhalter und Code-Begriffe in beiden Sprachen, jeder Schluessel eines Dialogs vorhanden und benutzt, gleiche Gliederung der Hilfe, Laengen der Code-Begriffe, die Tabelle der README.

Der Editor-Code in den `.html`-Dateien der Nodes (zum Beispiel die Geraeteliste des Config-Nodes und die Rueckfrage vor neuen VAPID-Schluesseln) laeuft in keinem automatischen Test. Aenderungen daran im echten Editor pruefen, auf Deutsch und auf Englisch, und mit Node-RED 4.0: Dessen aeltere Uebersetzungsbibliothek verhaelt sich anders als die von 4.1 und 5.

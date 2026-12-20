# Projektstatus

Stand: 2026-12-20, Version 0.3.1 (unveroeffentlicht). Die Versionen 0.1.0, 0.2.0 und 0.3.0 wurden nicht auf npm veroeffentlicht.

## Entscheidungen

- Standard-Web-Push mit VAPID statt proprietaerer Dienste: keine Konten, API-Schluessel oder Apps noetig. Die Zustellung laeuft zwangslaeufig ueber den Push-Dienst des jeweiligen Browserherstellers; Inhalte sind Ende-zu-Ende-verschluesselt.
- Bibliothek `web-push` 4.x (web-push-libs, Mozilla). Sie ist ESM-only und wird per dynamischem `import()` geladen.
- Payload im Declarative-Web-Push-Format (WebKit), damit Safari 18.4+ ohne Service Worker anzeigen kann; der mitgelieferte Service Worker verarbeitet dasselbe Format fuer alle anderen Browser.
- Subscriptions als JSON-Datei je Config-Node im Node-RED-userDir, atomar geschrieben, Modus 0600.

### Absicherung der Anmeldung (0.2.0)

- Anmeldecode als gemeinsames Geheimnis statt Benutzerverwaltung. Er ist optional, ein Credential vom Typ `text` (im Editor wieder lesbar, damit man ihn weitergeben kann) und mindestens 8 Zeichen lang. Mit einem kuerzeren Code liefert der Node die Seite gar nicht aus, statt sie ungeschuetzt zu oeffnen.
- Nur neue Geraete brauchen den Code und zaehlen gegen das Stundenlimit. Ein bekanntes Geraet weist sich ueber seinen Endpunkt im Store aus: beim Auffrischen (Seitenaufruf) und beim Ersetzen (`replaces` aus `pushsubscriptionchange`). Folge: Ein am Server entferntes Geraet meldet sich bei gesetztem Code nicht mehr von selbst wieder an, sondern wird nach dem Code gefragt. Nennt der Browser bei `pushsubscriptionchange` das alte Abo nicht, gilt dasselbe.
- Schutz vor dem Erraten des Codes: Nach 10 falschen Codes in 10 Minuten ruht die Anmeldung neuer Geraete, auch fuer den richtigen Code. Wer die Seite erreicht, kann die Anmeldung so blockieren; bekannte Geraete betrifft das nicht.
- Die Zaehler (falsche Codes, neue Anmeldungen pro Stunde) liegen im Speicher und beginnen mit jedem Deploy neu. Die dauerhafte Grenze ist `Max. subscriptions`, Standard jetzt 20 statt 1000; gespeicherte Werte bleiben.
- Die POST-Routen nehmen nur `application/json` von der eigenen Seite an (`Sec-Fetch-Site`, ersatzweise `Origin` gegen `Host`, `X-Forwarded-Host` und `Forwarded`, wie die Editor-API von Node-RED). Ein CSRF-Token gibt es nicht, weil die Routen keine Sitzung kennen. Anfragen ohne Browser-Header (Skripte) bleiben erlaubt.
- `httpNodeMiddleware` wird je Route eingebunden, wie beim HTTP-In-Node. Der Manifest-Link traegt `crossorigin="use-credentials"`.
- Fehlerhaftes JSON beantwortet bei gemeinsamem Pfad von Editor und HTTP-Nodes bereits Node-RED, ohne `NODE_ENV=production` mit einer Fehlerseite samt Serverpfaden. Das Paket kann das nicht aendern; die README nennt die Einstellung.
- Node-RED ist keine devDependency. Die Integrationstests laufen mit `npm install --no-save node-red` und in GitHub Actions im Job `integration`.

### Fehlerbehebungen (0.3.0)

- Geraetename: Der Store uebernimmt beim Auffrischen und beim Ersetzen alle Felder des bisherigen Eintrags, die die Anfrage nicht mitbringt. Ein leerer Name loescht den gespeicherten Namen deshalb nicht. Aendern laesst er sich bisher nur durch Abmelden und erneutes Anmelden; das Umbenennen gehoert zu Paket 4. Das Ereignis `updated` traegt den gespeicherten Namen.
- Zahl am App-Symbol: `app_badge` steht im Objekt `notification` und daneben. Grundlage ist der Quelltext von WebKit (`NotificationJSONParser.cpp`): Der Zweig `safari-7621-branch` (Safari 18.4 bis 18.6) liest den Wert im Objekt, `safari-7622-branch` (Safari 26) und `main` lesen ihn daneben. Beide nehmen eine Ziffernfolge oder eine Zahl an und uebergehen unbekannte Schluessel. Der Service Worker liest beide Stellen, die aeussere zuerst.
- Chrome Beta, Dev und Canary: `jmt17.google.com` steht mit ausdruecklichem Auftrag als exakter Name auf der Allowlist (`KNOWN_PUSH_SERVICE_HOSTS`), ohne Subdomains. Grundlage ist der Quelltext von Chromium (`components/push_messaging/push_messaging_constants.cc`): Alle Kanaele ausser Stable nutzen `https://jmt17.google.com/fcm/send/`. Ein dort abgeschalteter Schalter (`kPushMessagingGcmEndpointWebpushPath`) wuerde diese Kanaele auf `fcm.googleapis.com` umstellen; dann wird der Eintrag ueberfluessig.
- Lokale Fehler beim Senden: `web-push` meldet eigene Pruefungen, Verschluesselung und Netzwerkfehler mit gewoehnlichen Fehlern ohne Unterscheidungsmerkmal. `lib/push-client.js` bereitet die Anfrage nach einem Fehler ohne HTTP-Status deshalb noch einmal ohne Versand vor (`generateRequestDetails`). Schlaegt auch das fehl, wurde nichts gesendet (`LocalSendError`). Der Geraeteschluessel `p256dh` wird schon beim Anmelden als Punkt der Kurve geprueft. Ein unbrauchbarer Eintrag im Store wird bei Ziel "alle" geloggt, eine unbrauchbare `msg.subscription` nur in `msg.webPush` gemeldet, weil sie Eingabe des Flows ist.
- Schluesselpaar: Der oeffentliche Schluessel wird beim Start aus dem privaten abgeleitet und verglichen. Eingefuegte Schluessel werden von Leerraum und `=` am Ende befreit; die Pruefung im Editor laesst beides ebenfalls zu. Die Test-Fixture `createVapidKeys` lieferte fuer private Schluessel mit fuehrendem Nullbyte (1 von 256) ein Paar, das nicht zusammengehoert; das ist behoben.
- Status und Log: Der Send-Node zeigt das Ergebnis der letzten Nachricht mit Tag und Uhrzeit in der Ortszeit des Servers, im Format des Node-RED-Logs (`20 Dec 14:32:05`). Der Tag gehoert dazu, weil der Status bis zur naechsten Nachricht stehen bleibt. Der Subscribe-Node loggt die Ursache eines Speicherfehlers einmal je Ursache. Ein fehlgeschlagenes Lesen wird nicht gemerkt, der naechste Zugriff liest erneut. Eine Datei, die kein Store ist (kein JSON oder ohne Liste `subscriptions`), wird nach `<datei>.broken-<UTC-Zeit>` umbenannt, der Store beginnt leer und der Config-Node warnt im Log.
- Rueckfrage vor neuen VAPID-Schluesseln: `RED.notify` mit `modal`, sobald eines der beiden Schluesselfelder Inhalt hat. Ein gespeicherter privater Schluessel erscheint im Dialog als Platzhalter und zaehlt deshalb als Inhalt.
- Bekannte Einschraenkung: Schlaegt das Schreiben der Abo-Datei fehl, bleibt die Aenderung bis zum Neustart im Arbeitsspeicher. Ein Geraet, dessen Anmeldung mit 500 beantwortet wurde, erhaelt bis dahin trotzdem Nachrichten, und sein naechster Versuch zaehlt als Auffrischen.

### Name auf dem Home-Bildschirm (0.3.1)

- Das Manifest trug als `short_name` die ersten 12 Zeichen des App title. iOS schlaegt beim Hinzufuegen zum Home-Bildschirm genau diesen Wert vor und uebernimmt ihn unveraendert, also auch mitten im Wort abgeschnitten. Grundlage: ein Bildschirmfoto des Projektinhabers mit einem Vorschlag von genau 12 Zeichen und der WebKit-Fehlerbericht 182261, nach dem Safari den Namen aus `short_name` nimmt.
- `short_name` ist jetzt der volle App title. Das Paket kuerzt nicht selbst: Ein sinnvoller Kurzname laesst sich nicht errechnen, der Name ist im Dialog des Geraets aenderbar, und Home-Bildschirme kuerzen lange Namen selbst. Eine eigene Einstellung fuer den Kurznamen gibt es nicht.
- Ein schon hinzugefuegtes Symbol auf dem Home-Bildschirm behaelt seinen Namen, bis es entfernt und neu hinzugefuegt wird.

## Testnachweise

- `npm test`: 113 Tests fuer Validierung, Store, Payload, Anmeldeschutz, HTTP-Hilfen und alle drei Nodes. Darunter sind Tests mit echter `web-push`-Bibliothek (VAPID-Signatur geprueft, Payload mit `http_ece` entschluesselt, lokale Fehler von Netzwerkfehlern unterschieden) sowie `test/client-app.test.js` und `test/service-worker.test.js`, die das Skript der Anmeldeseite und den Service Worker ausfuehren, mit Stellvertretern fuer die Browser-Objekte.
- `npm run test:integration`: 17 Tests mit echtem Node-RED als Prozess, mit gemeinsamem und mit eigenem Editor-Pfad sowie mit einer defekten Abo-Datei. Gruen mit Node-RED 4.0.0, 4.1.18, 4.1.20 und 5.0.12. Gegenprobe zu 0.2.0: Gegen den Stand 0.1.0 schlugen alle damaligen 16 fehl.
- Gegenprobe zu 0.3.0: 31 einzelne Korrekturen wurden in einer Kopie zurueckgenommen. Jede laesst mindestens einen Test fehlschlagen.
- Gegenprobe zu 0.3.1: Mit der alten Kuerzung und ohne `short_name` schlaegt der neue Unit-Test fehl, mit der alten Kuerzung auch der Integrationstest in echtem Node-RED.
- Einmalige Pruefungen zu 0.3.1 mit Node-RED 5.0.12 und 4.1.20 (Skripte liegen nicht im Repository): Chromium liest das Manifest ohne Fehler, `name` und `short_name` sind der volle Titel. Update von der Paketdatei 0.3.0 auf die Paketdatei 0.3.1: Unter 0.3.0 traegt das Manifest den gekuerzten Namen, unter 0.3.1 den vollen Titel. Flow und Abo-Datei bleiben unveraendert, keine Warnungen oder Fehler im Log.
- Einmalige Pruefungen zu 0.3.0 (Skripte liegen nicht im Repository):
  - Rueckfrage vor neuen VAPID-Schluesseln im Editor in Chromium mit Node-RED 5.0.12, 4.1.20 und 4.0.0: Abbrechen behaelt die Schluessel, Ersetzen liefert ein zusammengehoeriges Paar, neuer Config-Node ohne Rueckfrage, Deploy.
  - Send-Node mit Node-RED 5.0.12 und 4.1.20 gegen einen Push-Dienst auf demselben Rechner ueber HTTPS: Status und Fehlertexte, Zeitangabe wie im Log desselben Laufs, entschluesselte Nutzlast mit `app_badge` an beiden Stellen, abgelaufenes Abo entfernt, unbrauchbarer Eintrag im Store, Schluessel mit `=`, Schluessel aus zwei Paaren.
  - Update von der Paketdatei 0.2.0 auf die Paketdatei 0.3.0 mit Node-RED 5.0.12 und 4.1.20, ohne Versand: Flow und Abo-Datei bleiben unveraendert, keine Warnungen oder Fehler im Log, Status beider Nodes im Editor. Unter 0.2.0 ging der Geraetename beim Auffrischen verloren und Chrome Beta wurde abgewiesen, unter 0.3.0 bleibt der Name und Chrome Beta meldet sich an. Ein unter 0.2.0 verlorener Name kommt nicht von selbst zurueck, sondern erst nach Abmelden und erneutem Anmelden mit Name. Ausserdem: defekte Abo-Datei beiseitegelegt, Schluessel aus zwei Paaren, Schluessel mit `=` und Leerraum.
- Einmalige Pruefungen zu 0.2.0 in Chromium mit Node-RED 5.0.12 (Skripte liegen nicht im Repository): Anmeldeseite mit ersetzten Push-Schnittstellen des Browsers (Code-Abfrage, Meldungen, Anmelden, erneutes Oeffnen, Abmelden, Anfragen einer fremden Seite), Dialog und Hilfe des Subscribe-Nodes im Editor (Code erzeugen, Warnung bei kurzem Code, Deploy, alter Flow ohne die neuen Felder), Manifest hinter `httpNodeAuth` (mit dem Attribut geladen, ohne es nicht).
- Rueckmeldung des Projektinhabers vom 2026-12-20 zu 0.3.0: Auf seinem iPhone bleibt der Geraetename nach erneutem Oeffnen der App erhalten, und die Zahl am App-Symbol erscheint. Die iOS-Version ist nicht genannt. Sein Bildschirmfoto des Dialogs "Zum Home-Bildschirm" zeigt den Schalter "Als Web-App oeffnen", den es ab iOS 26 gibt.
- Rueckmeldung des Projektinhabers vom 2026-12-20 zu 0.2.0: Mit seinem iPhone als Home-Bildschirm-App funktioniert es, mit einem Login vor der Seite.
- Version 0.1.0: lokaler Praxistest mit Node-RED 5.0.12 und Versand an einen lokalen Test-Push-Dienst.

Grenzen dieser Nachweise:

- Echte Geraete: nur das iPhone des Projektinhabers, siehe Rueckmeldungen. Der vorgeschlagene Name im Dialog "Zum Home-Bildschirm" ist mit 0.3.1 noch nicht auf einem Geraet geprueft. Die Anmeldung mit Chrome Beta, Dev oder Canary stuetzt sich auf den Quelltext von Chromium, nicht auf einen Versuch.
- Firefox und Safari auf dem Mac sind nicht geprueft.
- Die Rueckfrage im Editor ist in Chromium geprueft, nicht in anderen Browsern.

## Offen

- Praxistest mit echten Geraeten: vorgeschlagener Name beim Hinzufuegen zum Home-Bildschirm (0.3.1), Anmeldung mit Chrome Beta.
- npm-Publish und Eintrag auf flows.nodered.org: nur nach Freigabe. Vorher entscheiden, ob das Repository oeffentlich wird (Links in `package.json`, Herkunftsnachweis).
- PNG-Icons fuer den iOS-Home-Bildschirm (derzeit nur SVG). iOS zeigt stattdessen den ersten Buchstaben des Titels auf der Farbe aus `theme_color` (Bildschirmfoto vom 2026-12-20).
- Aenderungen am Store zuruecknehmen, wenn das Schreiben der Datei fehlschlaegt (siehe bekannte Einschraenkung oben).

Aus der Revision vom 2026-12-20 sind diese Pakete offen. Die Kuerzel stammen aus dem Revisionsbericht, der ausserhalb des Repositorys liegt. Paket 2 (Absichern) ist mit 0.2.0 erledigt, Paket 3 (Fehler beheben: F1 bis F5, F8, F10) mit 0.3.0.

- Paket 4, Geraeteverwaltung: Liste mit Loeschen, Sperren und Testnachricht (K1), gezieltes Senden an einzelne Geraete (K2), dauerhaftes Entfernen eines Geraets (S4, mit Anmeldecode seit 0.2.0 teilweise geloest), alte Abos nach einem Schluesselwechsel (F6), Ereignis `unsubscribed` nennt das Geraet nicht (F7).
- Paket 5, Texte: Hilfen auf Deutsch und Englisch (D1), Hilfe der drei Nodes (D2 bis D4), fehlende README-Abschnitte (D5), Projektdateien (D6), Anmeldeseite (K3), Editor (K4).
- Paket 6, nach Bedarf: weitere Optionen fuer Nachrichten (K5), Klickziel (K6), Proxy und erneuter Versuch (K7), Option fuer andere Push-Dienste (S5), stille Pfadkonflikte (F9), kleinere Punkte (F11), Browser-Test der Anmeldeseite (T2, mit `test/client-app.test.js` begonnen), Linter und Abdeckung in der CI (T3), Vorbereitung der Veroeffentlichung (T4), Kleinigkeiten (T5).

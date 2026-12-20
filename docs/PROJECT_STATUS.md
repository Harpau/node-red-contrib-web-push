# Projektstatus

Stand: 2026-12-20, Version 0.2.0 (unveroeffentlicht). Version 0.1.0 wurde nicht auf npm veroeffentlicht.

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

## Testnachweise

- `npm test`: 77 Tests fuer Validierung, Store, Payload, Anmeldeschutz, HTTP-Hilfen und alle drei Nodes. Darunter sind ein Integrationstest mit echter `web-push`-Bibliothek (VAPID-Signatur geprueft, Payload mit `http_ece` entschluesselt) und die Tests in `test/client-app.test.js`, die das Skript der Anmeldeseite gegen das echte Seitenmarkup ausfuehren, mit Stellvertretern fuer die Browser-Objekte.
- `npm run test:integration`: 16 Tests mit echtem Node-RED als Prozess, jeweils mit gemeinsamem und mit eigenem Editor-Pfad. Gruen mit Node-RED 4.0.0, 4.1.18, 4.1.20 und 5.0.12. Gegenprobe: Gegen den Stand 0.1.0 schlagen alle 16 fehl.
- Einmalige Pruefungen in Chromium mit Node-RED 5.0.12 (Skripte liegen nicht im Repository): Anmeldeseite mit ersetzten Push-Schnittstellen des Browsers (Code-Abfrage, Meldungen, Anmelden, erneutes Oeffnen, Abmelden, Anfragen einer fremden Seite), Dialog und Hilfe des Subscribe-Nodes im Editor (Code erzeugen, Warnung bei kurzem Code, Deploy, alter Flow ohne die neuen Felder), Manifest hinter `httpNodeAuth` (mit dem Attribut geladen, ohne es nicht).
- Version 0.1.0: lokaler Praxistest mit Node-RED 5.0.12 und Versand an einen lokalen Test-Push-Dienst.

Grenzen dieser Nachweise:

- Kein Test von 0.2.0 mit echten Geraeten und keine echte Zustellung ueber die Push-Dienste.
- Safari, Firefox und iOS sind nicht geprueft. Ob die iPhone-Web-App das Manifest hinter einem Login laedt, ist offen.
- Kein Test hinter einem echten Login-Proxy oder Tunnel.

## Offen

- Praxistest von 0.2.0 mit echten Geraeten (Android/Chrome, Desktop, iPhone als Home-Bildschirm-App) ueber HTTPS, auch hinter einem Login vor der Seite.
- npm-Publish und Eintrag auf flows.nodered.org: nur nach Freigabe. Vorher entscheiden, ob das Repository oeffentlich wird (Links in `package.json`, Herkunftsnachweis).
- PNG-Icons fuer den iOS-Home-Bildschirm (derzeit nur SVG).

Aus der Revision vom 2026-12-20 sind diese Pakete offen. Die Kuerzel stammen aus dem Revisionsbericht, der ausserhalb des Repositorys liegt.

- Paket 3, Fehler beheben: Geraetename geht beim erneuten Oeffnen der Seite verloren (F1), Zahl am App-Symbol wirkt ab Safari 26 nicht (F2), Chrome Beta/Dev/Canary nutzen einen Host ausserhalb der Allowlist (F3, braucht einen ausdruecklichen Auftrag), "push service not reachable" auch bei lokalen Fehlern (F4), Schluesselpaar wird nicht auf Zusammengehoerigkeit geprueft (F5), Status und Log sagen zu wenig (F8), "Generate VAPID keys" ueberschreibt ohne Rueckfrage (F10).
- Paket 4, Geraeteverwaltung: Liste mit Loeschen, Sperren und Testnachricht (K1), gezieltes Senden an einzelne Geraete (K2), dauerhaftes Entfernen eines Geraets (S4, mit Anmeldecode seit 0.2.0 teilweise geloest), alte Abos nach einem Schluesselwechsel (F6), Ereignis `unsubscribed` nennt das Geraet nicht (F7).
- Paket 5, Texte: Hilfen auf Deutsch und Englisch (D1), Hilfe der drei Nodes (D2 bis D4), fehlende README-Abschnitte (D5), Projektdateien (D6), Anmeldeseite (K3), Editor (K4).
- Paket 6, nach Bedarf: weitere Optionen fuer Nachrichten (K5), Klickziel (K6), Proxy und erneuter Versuch (K7), Option fuer andere Push-Dienste (S5), stille Pfadkonflikte (F9), kleinere Punkte (F11), Browser-Test der Anmeldeseite (T2, mit `test/client-app.test.js` begonnen), Linter und Abdeckung in der CI (T3), Vorbereitung der Veroeffentlichung (T4), Kleinigkeiten (T5).

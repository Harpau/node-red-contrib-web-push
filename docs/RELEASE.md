# Veroeffentlichung auf npm

0.8.0 ist seit dem 2026-12-22 die erste Version auf npm. Alle frueheren und jede spaeter uebersprungene (bisher 0.9.0) tragen im Changelog den Zusatz `not published to npm`. Was wirklich auf npm liegt, zeigt `npm view @compeso/node-red-contrib-web-push versions`. Jede Veroeffentlichung braucht eine ausdrueckliche Freigabe (AGENTS.md, Nicht-Ziele).

## Stand

- `node-red-dev validate` (0.1.6), das Pruefwerkzeug von Node-RED, bemaengelt am gepackten Paket nichts: Lizenz, Repository, Name mit Scope, Schluesselwort, Node.js- und Node-RED-Version, Beispiele fuer alle Nodes, Abhaengigkeiten. Es weist nur darauf hin, dass Node-RED 1 bis 3 nicht unterstuetzt werden; das ist so gewollt.
- Name: Unter dem Scope `@compeso` veroeffentlicht das npm-Konto `harpau` schon andere Pakete. Ohne Scope gibt es denselben Namen seit 2018 von einem anderen Autor (`node-red-contrib-web-push`, zuletzt 0.0.4 von 2021). Die Typnamen ueberschneiden sich nicht: Dessen Nodes heissen `web-push`, `web-push-notification` und `vapid-configuration`. Auch von 804 Node-RED-Paketen, die eine Suche auf npm am 2026-12-22 zu Push und Benachrichtigungen fand, nennt keines einen der vier Typnamen dieses Pakets.
- `.github/workflows/release.yml` stellt eine Version zur Freigabe bereit. Der Workflow laeuft nur, wenn ein Mensch ihn startet, prueft Zweig, Version und Changelog, laesst alle Pruefungen der CI laufen und endet mit `npm stage publish`. Damit liegt die Version auf npm, ist aber noch nicht oeffentlich.

## Erledigt: die erste Version

0.8.0 hat der Projektinhaber am 2026-12-22 selbst veroeffentlicht und danach auf https://flows.nodered.org/add/node in die [Flow Library](https://flows.nodered.org/node/@compeso/node-red-contrib-web-push) eingetragen. Der Workflow konnte das nicht uebernehmen, weil er sich erst fuer ein Paket einrichten laesst, das es auf npm schon gibt.

- Das GitHub-Repository ist seitdem oeffentlich. Waere es wieder privat, fuehrten die Links der npm-Seite (Repository, Issues, Homepage) fuer alle anderen ins Leere, und npm erzeugte fuer spaetere Versionen keinen Herkunftsnachweis (Provenance).
- npm zeigt neben 0.8.0 eine Version `0.0.0-stage`. Das ist der Platzhalter, den npm anlegt, wenn ein neues Paket zur Freigabe bereitgestellt wird; er enthaelt nur einen Hinweistext. `latest` zeigt auf die zuletzt freigegebene Version, eine Installation ohne Versionsangabe bekommt also das Paket.

## Erledigt: den Workflow auf npm einrichten

Der Workflow hat am 2026-12-22 mit 0.10.0 zum ersten Mal eine Version bereitgestellt. Dafuer ist auf npmjs.com in den Einstellungen des Pakets unter "Trusted Publisher" GitHub Actions gewaehlt. Muss die Verbindung neu angelegt werden, gelten diese Werte:

| Feld | Wert |
| --- | --- |
| Organization or user | `Harpau` |
| Repository | `node-red-contrib-web-push` |
| Workflow filename | `release.yml` |
| Environment name | leer |
| Allowed actions | nichts zusaetzlich ankreuzen; `npm stage publish` ist immer erlaubt |

Eine neue Verbindung verfaellt, wenn sie nicht innerhalb von zwei Tagen zum ersten Mal benutzt wird.

## Jede weitere Version

1. Version in `package.json` und `package-lock.json` setzen (`npm version --no-git-tag-version <version>`), im Changelog einen Eintrag `## <version> (JJJJ-MM-TT)` ohne Zusatz schreiben, beides ueber einen Pull Request auf main bringen. Eine Version, die nie auf npm war, bekommt dabei den Zusatz `not published to npm`.
2. Auf GitHub unter Actions den Workflow "Release" auf main starten und die Version zur Bestaetigung eintippen.
3. Auf npmjs.com unter "Staged Packages" den Inhalt pruefen und die Version mit dem zweiten Faktor freigeben oder verwerfen. Erst die Freigabe macht sie oeffentlich.
4. In der Flow Library auf der Seite des Pakets "request refresh" waehlen (nur angemeldet sichtbar).

Eine veroeffentlichte Version laesst sich nicht aendern und nur unter engen Bedingungen zurueckziehen. Ohne den Workflow geht es von Hand: in einem frischen Klon von main `npm ci`, `npm test` und `npm publish`, mit einem npm-Konto, das unter `@compeso` veroeffentlichen darf. npm fragt dabei nach dem zweiten Faktor.

Quellen, gelesen am 2026-12-21 und 2026-12-22: [Trusted Publishers](https://docs.npmjs.com/trusted-publishers), [Staged Publishing](https://docs.npmjs.com/staged-publishing), [Staged Publishing fuer neue Pakete](https://github.blog/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages), [`npm stage`](https://docs.npmjs.com/cli/v12/commands/npm-stage/), [Paketregeln von Node-RED](https://nodered.org/docs/creating-nodes/packaging).

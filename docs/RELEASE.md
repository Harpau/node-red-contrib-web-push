# Veroeffentlichung auf npm

0.8.0 ist die erste Version fuer npm. Alle frueheren tragen im Changelog den Zusatz `not published to npm`. Was wirklich auf npm liegt, zeigt `npm view @compeso/node-red-contrib-web-push versions`. Jede Veroeffentlichung braucht eine ausdrueckliche Freigabe (AGENTS.md, Nicht-Ziele).

## Stand der Vorbereitung

- `node-red-dev validate` (0.1.6), das Pruefwerkzeug von Node-RED, bemaengelt am gepackten Paket nichts: Lizenz, Repository, Name mit Scope, Schluesselwort, Node.js- und Node-RED-Version, Beispiele fuer alle Nodes, Abhaengigkeiten. Es weist nur darauf hin, dass Node-RED 1 bis 3 nicht unterstuetzt werden; das ist so gewollt.
- Name: Unter dem Scope `@compeso` veroeffentlicht das npm-Konto `harpau` schon andere Pakete. Ohne Scope gibt es denselben Namen seit 2018 von einem anderen Autor (`node-red-contrib-web-push`, zuletzt 0.0.4 von 2021). Die Typnamen ueberschneiden sich nicht: Dessen Nodes heissen `web-push`, `web-push-notification` und `vapid-configuration`. Auch von 804 Node-RED-Paketen, die eine Suche auf npm am 2026-12-22 zu Push und Benachrichtigungen fand, nennt keines einen der vier Typnamen dieses Pakets.
- `.github/workflows/release.yml` stellt eine Version zur Freigabe bereit. Der Workflow laeuft nur, wenn ein Mensch ihn startet, prueft Zweig, Version und Changelog, laesst alle Pruefungen der CI laufen und endet mit `npm stage publish`. Damit liegt die Version auf npm, ist aber noch nicht oeffentlich.

## Einmalig: die erste Version

Die erste Version veroeffentlicht ein Mensch von Hand, weil sich der Workflow erst fuer ein Paket einrichten laesst, das es auf npm schon gibt. Mit `npm stage publish` liesse sie sich seit Oktober 2026 auch zur Freigabe bereitstellen, aber dabei entsteht eine oeffentlich sichtbare Platzhalter-Version `0.0.0-stage`.

1. Das GitHub-Repository oeffentlich schalten. Bleibt es privat, fuehren die Links der npm-Seite (Repository, Issues, Homepage) fuer alle anderen ins Leere, und npm erzeugt fuer spaetere Versionen keinen Herkunftsnachweis (Provenance).
2. Der Eintrag der Version im Changelog steht auf main und traegt keinen Zusatz `not published to npm`.
3. In einem frischen Klon von main, mit einem npm-Konto, das unter `@compeso` veroeffentlichen darf:

   ```bash
   npm ci
   npm test
   npm pack --dry-run
   npm login
   npm publish
   ```

   `npm publish` nimmt statt des Klons auch eine Paketdatei von `npm pack`: `npm publish ./compeso-node-red-contrib-web-push-<version>.tgz`. npm fragt nach dem zweiten Faktor. Eine veroeffentlichte Version laesst sich nicht aendern und nur unter engen Bedingungen zurueckziehen.
4. Das Paket in die Flow Library eintragen: auf https://flows.nodered.org/add/node den Paketnamen angeben. Node-RED uebernimmt Pakete seit 2020 nicht mehr von selbst.

## Vor der zweiten Version: den Workflow einrichten

Auf npmjs.com in den Einstellungen des Pakets unter "Trusted Publisher" GitHub Actions waehlen und eintragen:

| Feld | Wert |
| --- | --- |
| Organization or user | `Harpau` |
| Repository | `node-red-contrib-web-push` |
| Workflow filename | `release.yml` |
| Environment name | leer |
| Allowed actions | nichts zusaetzlich ankreuzen; `npm stage publish` ist immer erlaubt |

Erst einrichten, wenn die naechste Version ansteht: Eine neue Verbindung verfaellt, wenn sie nicht innerhalb von zwei Tagen zum ersten Mal benutzt wird.

## Jede weitere Version

1. Version in `package.json` und `package-lock.json` setzen (`npm version --no-git-tag-version <version>`), im Changelog einen Eintrag `## <version> (JJJJ-MM-TT)` ohne Zusatz schreiben, beides ueber einen Pull Request auf main bringen.
2. Auf GitHub unter Actions den Workflow "Release" auf main starten und die Version zur Bestaetigung eintippen.
3. Auf npmjs.com unter "Staged Packages" den Inhalt pruefen und die Version mit dem zweiten Faktor freigeben oder verwerfen. Erst die Freigabe macht sie oeffentlich.
4. In der Flow Library auf der Seite des Pakets "request refresh" waehlen (nur angemeldet sichtbar).

Quellen, gelesen am 2026-12-21 und 2026-12-22: [Trusted Publishers](https://docs.npmjs.com/trusted-publishers), [Staged Publishing](https://docs.npmjs.com/staged-publishing), [Staged Publishing fuer neue Pakete](https://github.blog/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages), [`npm stage`](https://docs.npmjs.com/cli/v12/commands/npm-stage/), [Paketregeln von Node-RED](https://nodered.org/docs/creating-nodes/packaging).

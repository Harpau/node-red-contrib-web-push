# Veroeffentlichung auf npm

Bisher ist keine Version veroeffentlicht. Dieses Dokument beschreibt, was dafuer vorbereitet ist und welche Schritte ein Mensch selbst macht. Jede Veroeffentlichung braucht eine ausdrueckliche Freigabe (AGENTS.md, Nicht-Ziele).

## Stand der Vorbereitung

- `node-red-dev validate` (0.1.6), das Pruefwerkzeug von Node-RED, bemaengelt am gepackten Paket nichts: Lizenz, Repository, Name mit Scope, Schluesselwort, Node.js- und Node-RED-Version, eindeutige Node-Namen, Beispiele fuer alle Nodes, Abhaengigkeiten. Es weist nur darauf hin, dass Node-RED 1 bis 3 nicht unterstuetzt werden; das ist so gewollt.
- `.github/workflows/release.yml` stellt eine Version zur Freigabe bereit. Der Workflow laeuft nur, wenn ein Mensch ihn startet, prueft Zweig, Version und Changelog, laesst alle Pruefungen der CI laufen und endet mit `npm stage publish`. Damit liegt die Version auf npm, ist aber noch nicht oeffentlich.

## Einmalig: die erste Version

Die erste Version veroeffentlicht ein Mensch von Hand, weil sich der Workflow erst fuer ein Paket einrichten laesst, das es auf npm schon gibt.

1. Entscheiden, ob das GitHub-Repository oeffentlich wird. Bleibt es privat, fuehren die Links der npm-Seite (Repository, Issues, Homepage) fuer alle anderen ins Leere, und npm erzeugt keinen Herkunftsnachweis (Provenance).
2. Ein npm-Konto mit zweitem Faktor anlegen. Der Scope `@compeso` muss diesem Konto oder einer npm-Organisation gehoeren, fuer die es veroeffentlichen darf.
3. Im Changelog beim Eintrag der Version den Zusatz `not published to npm` entfernen und auf main bringen.
4. In einem frischen Klon von main:

   ```bash
   npm ci
   npm test
   npm pack --dry-run
   npm login
   npm publish
   ```

   Eine veroeffentlichte Version laesst sich nicht aendern und nur unter engen Bedingungen zurueckziehen.
5. Das Paket in die Flow Library eintragen: auf https://flows.nodered.org ueber das Pluszeichen, Auswahl "node". Node-RED uebernimmt Pakete seit 2020 nicht mehr von selbst.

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

Quellen, gelesen am 2026-12-21: [Trusted Publishers](https://docs.npmjs.com/trusted-publishers), [Staged Publishing](https://docs.npmjs.com/staged-publishing), [`npm stage`](https://docs.npmjs.com/cli/v12/commands/npm-stage/), [Paketregeln von Node-RED](https://nodered.org/docs/creating-nodes/packaging).

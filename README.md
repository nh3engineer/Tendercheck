# Tendercheck – LV-Prüfung

Desktop-App für Windows zur Prüfung von Leistungsverzeichnissen (LV):

1. **Vergleich Standard-LV ↔ neues LV** – Position für Position: geändert, neu, fehlt, umnummeriert, mit Wort-für-Wort-Markierung.
2. **Rechtschreibkorrektur** (offline, Deutsch DE + AT, Fachwörterbuch Kältetechnik). Eindeutige Tippfehler werden automatisch korrigiert und gespeichert, alle anderen zur Entscheidung angezeigt.
3. **Plausibilitätsprüfung technischer Bericht ↔ LV** – Kältemittel, Kennwerte (Leistungen, Temperaturen, Volumenströme, Schallpegel …), Komponenten und Stückzahlen. Läuft lokal, ohne Cloud-Dienst.
4. **Interaktiv**: jede Position direkt bearbeiten, löschen, Standardtext übernehmen oder fehlende Standardpositionen einfügen. Jede Änderung wird sofort gespeichert.
5. **PDF-Prüfbericht** mit allen Markierungen.

![Vergleich](docs/screenshots/02-vergleich.png)

## Ablauf

1. **Projektordner wählen.** Tendercheck erkennt die Dateien automatisch:
   - *Standard-LV*: Dateiname enthält „Standard“, „Vorlage“, „Muster-LV“ oder liegt im eingestellten Standard-LV-Ordner
   - *Neues LV*: das übrige LV im Ordner (GAEB bevorzugt)
   - *Technischer Bericht*: PDF/Word/Text mit „Bericht“, „Erläuterung“, „Beschreibung“ … im Namen
   Die Zuordnung lässt sich ändern und wird pro Projekt gemerkt (`.tendercheck\projekt.json` im Projektordner).
2. **Prüfung starten.** Das Original bleibt unverändert. Alle Korrekturen landen in `<Name>_geprüft.<Endung>` im selben Ordner. Beim nächsten Öffnen wird dort weitergearbeitet.
3. **Abweichungen abarbeiten** (Pfeiltasten ↑/↓ zum Blättern, Strg+S zum Speichern).
4. **PDF-Bericht** über den Button rechts oben.

## Unterstützte Formate

| Format | Lesen | Änderungen speichern |
|---|---|---|
| GAEB DA XML X81–X86 (3.x, 2.x) | ✓ | ✓ im selben Format, übrige Inhalte bleiben erhalten |
| Excel .xlsx / .xlsm | ✓ (Spalten über Kopfzeile erkannt) | ✓ im selben Format, Formatierung und Preise bleiben |
| Excel .xls, .csv, .ods | ✓ | als .xlsx |
| PDF, Word .docx, .txt | ✓ (Positionen über Ordnungszahl erkannt) | als .xlsx |
| GAEB 90 (D8x), ÖNORM A2063 | noch nicht | – |

Technischer Bericht: PDF, Word (.docx) oder Text.

## Installation im Unternehmen

Jeder Build auf GitHub (Actions → „Build und Test“) erzeugt:

- `Tendercheck-Setup-<Version>.exe` – Installer (Benutzer oder alle Benutzer, Startmenü- und Desktop-Verknüpfung). Stille Installation für Softwareverteilung (Intune, GPO, Baramundi …): `Tendercheck-Setup-<Version>.exe /S` bzw. `/S /allusers`.
- `Tendercheck-<Version>-portable.exe` – ohne Installation, z. B. vom Netzlaufwerk.

Ein Release mit Download-Links entsteht automatisch, wenn ein Tag `v1.0.0` usw. gepusht wird.

> Die EXE ist nicht code-signiert. Windows SmartScreen zeigt deshalb beim ersten Start „Unbekannter Herausgeber“. Für die Verteilung im Unternehmen kann ein Code-Signing-Zertifikat hinterlegt werden (electron-builder: `CSC_LINK` / `CSC_KEY_PASSWORD` als GitHub-Secrets).

### Firmen-Konfiguration

Eine `config.json` (Vorlage: [`config.beispiel.json`](config.beispiel.json)) legt firmenweite Vorgaben fest. Gesucht wird in dieser Reihenfolge:

1. Pfad in der Umgebungsvariablen `TENDERCHECK_CONFIG`
2. `config.json` neben der `Tendercheck.exe`
3. `%PROGRAMDATA%\Tendercheck\config.json`

| Schlüssel | Bedeutung |
|---|---|
| `firmenname` | erscheint im PDF-Bericht |
| `standardOrdner` | Ordner mit den Standard-LVs (z. B. auf dem Server) |
| `firmenWoerterbuch` | Textdatei, ein Wort pro Zeile, gilt für alle |
| `logo` | Pfad zu SVG/PNG für Kopfzeile und PDF |
| `farben` | überschreibt Farbvariablen aus `src/renderer/theme.css` |

## Farben und Logo

Alle Farben stehen zentral in [`src/renderer/theme.css`](src/renderer/theme.css) (gilt für App und PDF). Das Logo wird aus `assets/logo.svg` bzw. `assets/logo.png` geladen; ohne Datei zeigt die App einen Platzhalter.

## Entwicklung

```bash
npm install
npm start            # App starten
npm test             # automatische Tests (Parser, Vergleich, Rechtschreibung, Plausibilität, Speichern)
npm run dist:win     # Windows-Installer bauen (unter Windows)
```

Aufbau:

- `src/core/` – Logik ohne Electron: Parser (`parsers/`), Vergleich, Rechtschreibung, Plausibilität, Sitzung, PDF-HTML
- `src/main/` – Electron-Hauptprozess, Einstellungen, Ordnersuche, Rechtschreib-Worker
- `src/renderer/` – Oberfläche (HTML/CSS/JS ohne Framework)
- `beispiele/` – Beispielprojekt zum Ausprobieren
- `assets/woerterbuch/kaeltetechnik.txt` – Fachwörterbuch (erweiterbar)

Lizenzhinweis: Die deutschen Hunspell-Wörterbücher (`dictionary-de`, `dictionary-de-at`) stehen unter GPL-2.0/GPL-3.0.

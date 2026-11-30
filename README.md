# Tendercheck – LV-Prüfung

Desktop-App für Windows zur Prüfung von Leistungsverzeichnissen (LV):

1. **Vergleich Standard-LV ↔ neues LV** – Position für Position: geändert, neu, fehlt, umnummeriert, mit Wort-für-Wort-Markierung.
2. **Rechtschreibkorrektur** (offline, Deutsch DE + AT, Fachwörterbuch Kältetechnik). Eindeutige Tippfehler werden automatisch korrigiert und gespeichert, alle anderen zur Entscheidung angezeigt.
3. **Plausibilitätsprüfung technischer Bericht ↔ LV** – Kältemittel, Kennwerte (Leistungen, Temperaturen, Volumenströme, Schallpegel …), Komponenten und Stückzahlen. Läuft immer lokal und regelbasiert; optional zusätzlich per KI (Mistral, Claude oder lokal über Ollama).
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
4. **Exportieren als …** Excel, GAEB DA XML, ÖNORM A 2063 oder GAEB 90.
5. **PDF-Bericht** über den Button rechts oben.

## Unterstützte Formate

| Format | Lesen | Änderungen speichern |
|---|---|---|
| GAEB DA XML X81–X86 (3.x, 2.x) | ✓ | ✓ im selben Format, übrige Inhalte bleiben erhalten |
| Excel .xlsx / .xlsm | ✓ (Spalten über Kopfzeile erkannt) | ✓ im selben Format, Formatierung und Preise bleiben |
| ÖNORM A 2063 (ONLV-XML, .onlv/.xml) | ✓ (LG/ULG, Grundtext + Folgepositionen) | ✓ im selben Format |
| GAEB 90 (D81–D86) | ✓ | als .xlsx |
| Excel .xls, .csv, .ods | ✓ | als .xlsx |
| PDF, Word .docx, .txt | ✓ (Positionen über Ordnungszahl erkannt) | als .xlsx |

Technischer Bericht: PDF, Word (.docx) oder Text.

### Exportieren als …

Über **Exportieren als …** (rechts oben) lässt sich das geprüfte LV in jedem dieser Formate speichern, unabhängig vom Eingangsformat. Das Format wird im Speichern-Dialog unter *Dateityp* gewählt:

| Exportformat | Hinweis |
|---|---|
| Excel (.xlsx) | Standard. OZ, Kurztext, Langtext, Menge, Einheit, Gliederung als Zwischenzeilen |
| GAEB DA XML (.x83) | GAEB 3.3 mit LV-Gliederung |
| ÖNORM A 2063 (.onlv) | Positionen als ungeteilte Positionen; zweistufige OZ (01.0010) werden zu LG.ULG.Pos (01.00.0010) |
| GAEB 90 (.d83) | OZ max. 9 Stellen, Codepage 437 (³ wird als 3 geschrieben) |

Wird das Originalformat gewählt, schreibt Tendercheck die Originaldatei fort, d. h. Preise, Formatierung und Zusatzdaten bleiben erhalten. Bei einem Formatwechsel werden die LV-Inhalte (Gliederung, Positionen, Texte, Mengen, Einheiten) übertragen.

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
| `ki` | Vorgabe für die KI-Prüfung: `anbieter` (`mistral`, `claude`, `ollama`), `modell`, `ollamaUrl`, optional `apiKey` als Firmenschlüssel |

## KI-Zusatzprüfung (optional)

Die regelbasierte Plausibilitätsprüfung läuft immer. Zusätzlich kann ein Sprachmodell Bericht und LV fachlich gegeneinander prüfen:

- **Anbieter** unter *Einstellungen → KI-Prüfung*: Mistral AI (Standard, EU-Server), Anthropic Claude oder ein lokales Modell über Ollama (Daten verlassen den Rechner nicht).
- **API-Schlüssel** pro Benutzer, verschlüsselt mit Windows DPAPI gespeichert; alternativ ein Firmenschlüssel in der `config.json`.
- **Pro Projekt einschaltbar** im Bereich *Plausibilität*; dann läuft die KI-Prüfung bei jedem Prüfungsstart mit. Sonst per Button „Jetzt prüfen“.
- KI-Befunde sind mit „KI“ gekennzeichnet, verweisen auf die betroffenen Positionen und erscheinen auch im PDF-Bericht.

## Farben und Logo

Design nach Eckert & Partner: schwarze Bildmarke (`assets/logo.png`) und der Farbverlauf Altrosa `#ECBFB4` → Flieder `#DCC3D2` (aus der Vorlage ausgelesen). Alle Farben stehen zentral in [`src/renderer/theme.css`](src/renderer/theme.css) und gelten für App und PDF.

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

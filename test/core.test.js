'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');

const { loadLv, saveLv } = require('../src/core/parsers');
const { textToPositions } = require('../src/core/parsers/text');
const { compareLvs, summarize } = require('../src/core/compare');
const { SpellChecker, checkPositions } = require('../src/core/spell');
const { checkPlausibility, findRefrigerants, findParams } = require('../src/core/plausibility');
const { ReviewSession } = require('../src/core/session');
const { buildReportHtml } = require('../src/core/report');
const { normalizeOz, parseNumber } = require('../src/core/model');

const EX = path.join(__dirname, '..', 'beispiele');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tc-test-'));

let checker;
const getChecker = () => (checker ||= new SpellChecker());

test('Modell: OZ und Zahlen normalisieren', () => {
  assert.equal(normalizeOz('01.02.0010'), '1.2.10');
  assert.equal(normalizeOz(' 1.2.10 '), '1.2.10');
  assert.equal(parseNumber('1.250,5'), 1250.5);
  assert.equal(parseNumber('12,5'), 12.5);
  assert.equal(parseNumber('3.5'), 3.5);
  assert.equal(parseNumber(''), null);
});

test('GAEB: Positionen, Gliederung und Mengen lesen', async () => {
  const lv = await loadLv(path.join(EX, 'Standard-LV.X83'));
  assert.equal(lv.format, 'gaeb');
  assert.equal(lv.positions.length, 9);
  const p = lv.positions[0];
  assert.equal(p.oz, '01.0010');
  assert.equal(p.kurztext, 'Kaltwassersatz liefern und montieren');
  assert.match(p.langtext, /Kälteleistung 250 kW/);
  assert.equal(p.menge, 1);
  assert.equal(p.einheit, 'Stk');
  assert.deepEqual(p.path, ['01 Kälteerzeugung']);
  assert.equal(lv.positions[3].menge, 120);
});

test('GAEB: Bearbeiten, Löschen und Einfügen werden zurückgeschrieben', async () => {
  const dir = tmp();
  const lv = await loadLv(path.join(EX, 'LV_Musterbetrieb.X83'));
  const std = await loadLv(path.join(EX, 'Standard-LV.X83'));
  lv.positions[0].kurztext = 'Kaltwassersatz geändert';
  lv.positions[0].menge = 2.5;
  lv.positions.splice(1, 1); // 01.0020 löschen
  const missing = std.positions.find((p) => p.oz === '03.0020');
  const copy = { ...missing, id: 'neu1', ref: undefined };
  const idx = lv.positions.findIndex((p) => p.oz === '03.0030');
  lv.positions.splice(idx, 0, copy);
  const target = path.join(dir, 'out.X83');
  const { lv: re, failed } = await saveLv(lv, target);
  assert.deepEqual(failed, []);
  assert.equal(re.positions.length, lv.positions.length);
  assert.equal(re.positions[0].kurztext, 'Kaltwassersatz geändert');
  assert.equal(re.positions[0].menge, 2.5);
  assert.ok(!re.positions.some((p) => p.oz === '01.0020'));
  const ins = re.positions.find((p) => p.oz === '03.0020');
  assert.ok(ins, 'eingefügte Position vorhanden');
  assert.equal(ins.kurztext, 'Druckprüfung und Dichtheitsprüfung');
  assert.deepEqual(re.positions.slice(-2).map((p) => p.oz), ['03.0020', '03.0030']);
  const xml = fs.readFileSync(target, 'utf8');
  assert.match(xml, /^<\?xml/);
  assert.match(xml, /<GAEBInfo>/); // übrige Inhalte bleiben erhalten
});

async function makeExcel(file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('LV');
  ws.addRow(['Projekt Muster']);
  ws.addRow([]);
  ws.addRow(['Pos.', 'Kurztext', 'Langtext', 'Menge', 'Einheit', 'EP']);
  ws.addRow(['01', 'Kälteerzeugung']);
  ws.addRow(['01.0010', 'Verdichter liefern', 'Schraubenverdichter R717', 2, 'Stk']);
  ws.addRow(['01.0020', 'Verflüsiger liefern', 'Luftgekühlt', 1, 'Stk']);
  ws.addRow(['01.0030', 'Montage', 'Montage komplett', 1, 'psch']);
  ws.getCell('F5').value = 1234.5; // Preis darf nicht verloren gehen
  await wb.xlsx.writeFile(file);
}

test('Excel: Spalten erkennen, bearbeiten, löschen, einfügen', async () => {
  const dir = tmp();
  const file = path.join(dir, 'LV.xlsx');
  await makeExcel(file);
  const lv = await loadLv(file);
  assert.equal(lv.format, 'xlsx');
  assert.deepEqual(lv.positions.map((p) => p.oz), ['01.0010', '01.0020', '01.0030']);
  assert.deepEqual(lv.positions[0].path, ['01 Kälteerzeugung']);
  lv.positions[1].kurztext = 'Verflüssiger liefern';
  lv.positions.splice(2, 1);
  lv.positions.splice(1, 0, { id: 'x', oz: '01.0015', kurztext: 'Ölabscheider', langtext: 'mit Rückführung', menge: 1, einheit: 'Stk', path: [] });
  const target = path.join(dir, 'LV_geprüft.xlsx');
  const { lv: re } = await saveLv(lv, target);
  assert.deepEqual(re.positions.map((p) => p.oz), ['01.0010', '01.0015', '01.0020']);
  assert.equal(re.positions[2].kurztext, 'Verflüssiger liefern');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(target);
  assert.equal(wb.worksheets[0].getCell('F5').value, 1234.5);
});

test('PDF/Word-Text: Positionen mit OZ, Menge und Einheit erkennen', () => {
  const text = `Leistungsverzeichnis
01 Kälteerzeugung
01.0010 Kaltwassersatz liefern 1,000 Stk ........ ........
Kaltwassersatz mit R290, 250 kW.
Inklusive Grundrahmen.
01.0020 Rückkühler liefern
Trockenkühler für Aufstellung im Freien.
2,000 Stk
Seite 1 von 3
Datum 01.12.2026`;
  const pos = textToPositions(text);
  assert.equal(pos.length, 2);
  assert.equal(pos[0].oz, '01.0010');
  assert.equal(pos[0].kurztext, 'Kaltwassersatz liefern');
  assert.equal(pos[0].menge, 1);
  assert.equal(pos[0].einheit, 'Stk');
  assert.match(pos[0].langtext, /Inklusive Grundrahmen/);
  assert.equal(pos[1].menge, 2);
});

test('Vergleich: geändert, neu, fehlt, gleich', async () => {
  const std = await loadLv(path.join(EX, 'Standard-LV.X83'));
  const neu = await loadLv(path.join(EX, 'LV_Musterbetrieb.X83'));
  const rows = compareLvs(std, neu);
  const by = (oz) => rows.find((r) => (r.neu || r.std).oz === oz);
  assert.equal(by('01.0010').status, 'geändert');
  assert.deepEqual(by('01.0010').changes, ['langtext']);
  assert.ok(by('01.0010').diff.langtext.some((d) => d.removed && d.value.includes('250')));
  assert.equal(by('01.0020').status, 'geändert');
  assert.equal(by('01.0030').status, 'fehlt');
  assert.equal(by('02.0040').status, 'neu');
  assert.equal(by('02.0030').status, 'gleich');
  assert.deepEqual(summarize(rows), { gleich: 3, 'geändert': 4, verschoben: 0, neu: 1, fehlt: 2 });
  // fehlende Position steht an der richtigen Stelle
  const keys = rows.map((r) => (r.neu || r.std).oz);
  assert.ok(keys.indexOf('01.0030') === keys.indexOf('01.0020') + 1);
});

test('Vergleich: umnummerierte Position wird über den Text gefunden', () => {
  const mk = (oz, k, l) => ({ id: oz, oz, kurztext: k, langtext: l, menge: 1, einheit: 'Stk', path: [] });
  const std = { positions: [mk('01.0010', 'Verdichter liefern', 'Schraubenverdichter mit Ölabscheider')] };
  const neu = { positions: [mk('02.0050', 'Verdichter liefern', 'Schraubenverdichter mit Ölabscheider')] };
  const rows = compareLvs(std, neu);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'verschoben');
});

test('Rechtschreibung: Fachbegriffe und Komposita, Tippfehler mit Vorschlag', () => {
  const c = getChecker();
  for (const w of ['Kältemittelrohrleitung', 'Schraubenverdichters', 'Wärmepumpe', 'Druckprüfung', 'Absperrventil', 'bauseits', 'Kälteanlagenbauer']) {
    assert.ok(c.isCorrect(w), `${w} sollte korrekt sein`);
  }
  const issues = c.checkText('Die Lieferrung der Rohrleitnug erfolgt inkl. Montage, R290 und DN50.');
  assert.deepEqual(issues.map((i) => i.word), ['Lieferrung', 'Rohrleitnug']);
  assert.equal(issues[0].suggestions[0], 'Lieferung');
  assert.equal(issues[1].suggestions[0], 'Rohrleitung');
  assert.ok(issues.every((i) => i.auto));
});

test('Plausibilität: Kältemittel, Kennwerte, Komponenten, Stückzahlen', () => {
  assert.deepEqual([...findRefrigerants('Kältemittel R 717 (Ammoniak) und R-1234ze').keys()].sort(), ['R1234ze', 'R717']);
  const params = findParams('Die Kälteleistung beträgt 1.250 kW. Kaltwasser 6/12 °C.');
  assert.deepEqual(params.map((p) => [p.key, p.value]), [['kaelteleistung', 1250], ['vorlauf', 6], ['ruecklauf', 12]]);

  const lv = {
    positions: [
      { id: 'a', oz: '1.1', kurztext: 'Kaltwassersatz', langtext: 'Kältemittel R134a, Kälteleistung 200 kW', menge: 1, einheit: 'Stk' },
      { id: 'b', oz: '1.2', kurztext: 'Rückkühler', langtext: '', menge: 3, einheit: 'Stk' },
    ],
  };
  const report = 'Kaltwassersatz mit R290, Kälteleistung 250 kW. Es werden 2 Rückkühler aufgestellt. Eine Gaswarnanlage ist vorzusehen.';
  const { findings } = checkPlausibility(report, lv);
  const titles = findings.map((f) => f.title).join('\n');
  assert.match(titles, /R290 aus dem Bericht kommt im LV nicht vor/);
  assert.match(titles, /R134a im LV, aber nicht im Bericht/);
  assert.match(titles, /Kälteleistung: LV-Pos\. 1\.1 nennt 200 kW, Bericht 250 kW/);
  assert.match(titles, /Rückkühler: Bericht 2 Stk, LV 3 Stk/);
  assert.match(titles, /Gaswarnanlage: im Bericht beschrieben/);
  assert.equal(findings[0].severity, 'fehler');
});

test('Plausibilität: verneinte Komponenten zählen nicht', () => {
  const { findings } = checkPlausibility('Ein Pufferspeicher ist nicht erforderlich.', { positions: [] });
  assert.ok(!findings.some((f) => /Pufferspeicher/.test(f.title)));
});

test('Sitzung: Autokorrektur, Bearbeiten, Löschen, Übernehmen, Speichern, Bericht', async () => {
  const dir = tmp();
  for (const f of ['Standard-LV.X83', 'LV_Musterbetrieb.X83', 'Technischer_Bericht.txt']) fs.copyFileSync(path.join(EX, f), path.join(dir, f));
  const c = getChecker();
  const s = new ReviewSession({ checkSpelling: async (positions) => checkPositions(c, positions) });
  await s.start({
    standardPath: path.join(dir, 'Standard-LV.X83'),
    newPath: path.join(dir, 'LV_Musterbetrieb.X83'),
    reportPath: path.join(dir, 'Technischer_Bericht.txt'),
  });
  const working = path.join(dir, 'LV_Musterbetrieb_geprüft.X83');
  assert.ok(fs.existsSync(working), 'Arbeitskopie gespeichert');
  assert.deepEqual(s.autoFixes.map((f) => f.to).sort(), ['Absperrventil', 'Dämmung', 'Lieferung']);
  assert.equal(s.spelling.length, 0);
  // Original unverändert
  assert.match(fs.readFileSync(path.join(dir, 'LV_Musterbetrieb.X83'), 'utf8'), /Dämung/);
  assert.match(fs.readFileSync(working, 'utf8'), /Dämmung Kaltwasserleitung/);

  // Kälteleistung korrigieren -> Plausibilitätsfehler verschwindet
  const p1 = s.newLv.positions.find((p) => p.oz === '01.0010');
  assert.ok(s.plausibility.findings.some((f) => f.posIds.includes(p1.id)));
  await s.updatePosition(p1.id, { langtext: p1.langtext.replace('220 kW', '250 kW') });
  assert.ok(!s.plausibility.findings.some((f) => f.posIds.includes(p1.id)));
  assert.equal(s.rows.find((r) => r.neu && r.neu.id === p1.id).status, 'gleich');

  // Position löschen
  const p4 = s.newLv.positions.find((p) => p.oz === '02.0040');
  await s.deletePosition(p4.id);
  assert.ok(!fs.readFileSync(working, 'utf8').includes('Absperrklappe'));

  // fehlende Standardposition übernehmen
  const miss = s.rows.find((r) => r.status === 'fehlt' && r.std.oz === '01.0030');
  await s.adoptStandard(miss.std.id);
  assert.equal(s.rows.find((r) => r.std && r.std.oz === '01.0030').status, 'gleich');
  assert.match(fs.readFileSync(working, 'utf8'), /Pufferspeicher 2000 l/);

  // Standardmenge übernehmen
  const p2 = s.newLv.positions.find((p) => p.oz === '02.0010');
  const std2 = s.stdLv.positions.find((p) => p.oz === '02.0010');
  await s.applyStandard(p2.id, std2.id, ['menge']);
  assert.equal(s.findNew(p2.id).menge, 120);

  // Autokorrektur rückgängig
  const fix = s.autoFixes.find((f) => f.to === 'Lieferung');
  await s.undoAutoFix(fix.id);
  assert.match(s.findNew(fix.posId).langtext, /Lieferrung/);

  // Fortsetzen: neue Sitzung lädt die Arbeitskopie
  const s2 = new ReviewSession({ checkSpelling: async (positions) => checkPositions(c, positions) });
  const res = await s2.start({ standardPath: path.join(dir, 'Standard-LV.X83'), newPath: path.join(dir, 'LV_Musterbetrieb.X83') });
  assert.equal(res.resumed, true);
  assert.ok(s2.newLv.positions.some((p) => p.oz === '01.0030'));

  const html = buildReportHtml(s.snapshot(), { projectName: 'Test' });
  assert.match(html, /LV-Prüfbericht – Test/);
  assert.match(html, /<ins>/);
});

test('Sitzung: PDF-/Text-LV wird als Excel gespeichert', async () => {
  const dir = tmp();
  fs.copyFileSync(path.join(EX, 'Standard-LV.X83'), path.join(dir, 'Standard-LV.X83'));
  fs.writeFileSync(
    path.join(dir, 'LV_neu.txt'),
    '01 Kälteerzeugung\n01.0010 Kaltwassersatz liefern und montieren 1,000 Stk\nKaltwassersatz mit Schraubenverdichter, Kältemittel R290.\n'
  );
  const c = getChecker();
  const s = new ReviewSession({ checkSpelling: async (positions) => checkPositions(c, positions) });
  await s.start({ standardPath: path.join(dir, 'Standard-LV.X83'), newPath: path.join(dir, 'LV_neu.txt') });
  assert.ok(fs.existsSync(path.join(dir, 'LV_neu_geprüft.xlsx')));
  assert.equal(s.newLv.format, 'xlsx');
  assert.equal(s.snapshot().summary.fehlt, 8);
});

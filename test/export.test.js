'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadLv } = require('../src/core/parsers');
const { exportLv, formatFromPath, FORMATS } = require('../src/core/export');

const root = path.join(__dirname, '..');
const sources = ['beispiele/LV_Musterbetrieb.X83', 'test/fixtures/onorm.onlv', 'test/fixtures/gaeb90.d83'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-export-'));

for (const src of sources) {
  for (const format of Object.keys(FORMATS)) {
    test(`Export ${path.basename(src)} → ${format}`, async () => {
      const lv = await loadLv(path.join(root, src));
      lv.positions[0].langtext += '\nKorrigierter Zusatz mit Umlauten äöü ß, 6/12 °C.';
      const out = path.join(tmp, `${path.basename(src)}.${FORMATS[format].ext}`);
      fs.writeFileSync(out, await exportLv(lv, format));
      const back = await loadLv(out);
      assert.strictEqual(back.positions.length, lv.positions.length);
      lv.positions.forEach((p, i) => {
        const b = back.positions[i];
        // ÖNORM verlangt LG.ULG.Pos – zweistufige OZ bekommen ULG "00"
        const oz = format === 'onorm' && p.oz.split('.').length === 2 ? p.oz.replace('.', '.00.') : p.oz;
        assert.strictEqual(b.oz, oz);
        assert.strictEqual(b.kurztext, p.kurztext);
        // GAEB 90 kennt kein ³ (Codepage 437)
        assert.strictEqual(b.langtext, format === 'gaeb90' ? p.langtext.replace(/³/g, '3') : p.langtext);
        assert.strictEqual(b.menge, p.menge);
        assert.strictEqual(b.einheit, p.einheit);
      });
    });
  }
}

test('Format aus Dateiendung', () => {
  assert.strictEqual(formatFromPath('a/LV_geprüft.xlsx'), 'xlsx');
  assert.strictEqual(formatFromPath('LV.X83'), 'gaeb');
  assert.strictEqual(formatFromPath('LV.onlv'), 'onorm');
  assert.strictEqual(formatFromPath('LV.d83'), 'gaeb90');
  assert.strictEqual(formatFromPath('LV.txt'), null);
});

test('GAEB 90 meldet zu lange Ordnungszahlen verständlich', async () => {
  const lv = await loadLv(path.join(root, 'beispiele/LV_Musterbetrieb.X83'));
  lv.positions[0].oz = '01.02.03.0000010';
  await assert.rejects(exportLv(lv, 'gaeb90'), /für GAEB 90 zu lang/);
});

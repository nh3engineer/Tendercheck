'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadLv, saveLv } = require('../src/core/parsers');
const { runAiCheck, parseJson } = require('../src/core/ai');

const FX = path.join(__dirname, 'fixtures');

test('ÖNORM A2063: LG/ULG, Grundtext + Folgeposition, ungeteilte Position', async () => {
  const lv = await loadLv(path.join(FX, 'onorm.onlv'));
  assert.equal(lv.format, 'onorm');
  assert.deepEqual(lv.positions.map((p) => p.oz), ['01.01.01A', '01.01.01B', '01.01.02']);
  const a = lv.positions[0];
  assert.equal(a.kurztext, 'Kaltwassersatz 250 kW');
  assert.equal(a.menge, 1);
  assert.equal(a.einheit, 'Stk');
  assert.match(a.langtext, /^Kaltwassersatz mit Schraubenverdichter.*\nKälteleistung 250 kW\.$/s);
  assert.deepEqual(a.path, ['01 Kälteerzeugung', '01.01 Kaltwassersätze']);
});

test('ÖNORM A2063: Bearbeiten, Löschen, Einfügen und Grundtext bleibt einmalig', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-on-'));
  const lv = await loadLv(path.join(FX, 'onorm.onlv'));
  lv.positions[0].menge = 3;
  lv.positions[0].langtext += '\nZusatz';
  lv.positions.splice(1, 1);
  lv.positions.push({ id: 'n', oz: '01.01.03', kurztext: 'Gaswarnanlage', langtext: 'nach EN 378', menge: 1, einheit: 'psch', path: [] });
  const target = path.join(dir, 'out.onlv');
  const { lv: re, failed } = await saveLv(lv, target);
  assert.deepEqual(failed, []);
  assert.deepEqual(re.positions.map((p) => p.oz), ['01.01.01A', '01.01.02', '01.01.03']);
  assert.equal(re.positions[0].menge, 3);
  assert.match(re.positions[0].langtext, /Zusatz$/);
  const xml = fs.readFileSync(target, 'utf8');
  assert.equal(xml.match(/Kaltwassersatz mit Schraubenverdichter/g).length, 1, 'Grundtext nicht dupliziert');
  assert.ok(!xml.includes('400 kW'));
});

test('GAEB 90: Sätze 11/12/21/25/26 lesen', async () => {
  const lv = await loadLv(path.join(FX, 'gaeb90.d83'));
  assert.equal(lv.format, 'gaeb90');
  assert.deepEqual(lv.positions.map((p) => [p.oz, p.menge, p.einheit]), [['01.0010', 1, 'Stk'], ['01.0020', 2, 'Stk']]);
  assert.equal(lv.positions[0].kurztext, 'Kaltwassersatz liefern und montieren');
  assert.match(lv.positions[0].langtext, /Kälteleistung 250 kW/);
  assert.deepEqual(lv.positions[0].path, ['01 Kälteerzeugung']);
});

const POS = [
  { id: 'a', oz: '01.0010', kurztext: 'Kaltwassersatz', langtext: 'Kälteleistung 220 kW', menge: 1, einheit: 'Stk' },
  { id: 'b', oz: '01.0020', kurztext: 'Rückkühler', langtext: '', menge: 2, einheit: 'Stk' },
];
const AI_JSON = { findings: [{ severity: 'fehler', category: 'Kennwerte', title: 'Kälteleistung weicht ab', detail: '220 statt 250 kW', reportExcerpt: 'Kälteleistung 250 kW', oz: ['01.0010'] }] };

test('KI: Mistral-Anfrage und Zuordnung der Befunde', async () => {
  let req;
  const fetchImpl = async (url, init) => {
    req = { url, init, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(AI_JSON) } }] }) };
  };
  const f = await runAiCheck({ provider: 'mistral', apiKey: 'k', fetchImpl }, 'Kälteleistung 250 kW', POS);
  assert.equal(req.url, 'https://api.mistral.ai/v1/chat/completions');
  assert.equal(req.init.headers.Authorization, 'Bearer k');
  assert.equal(req.body.model, 'mistral-large-latest');
  assert.match(req.body.messages[1].content, /\[OZ 01\.0010\] Kaltwassersatz/);
  assert.equal(f.length, 1);
  assert.deepEqual(f[0].posIds, ['a']);
  assert.equal(f[0].category, 'KI · Kennwerte');
  assert.equal(f[0].source, 'ki');
});

test('KI: Ollama lokal, Fehlermeldung wenn nicht erreichbar', async () => {
  const ok = async (url) => {
    assert.equal(url, 'http://localhost:11434/api/chat');
    return { ok: true, json: async () => ({ message: { content: '```json\n' + JSON.stringify(AI_JSON) + '\n```' } }) };
  };
  const f = await runAiCheck({ provider: 'ollama', fetchImpl: ok }, 'Bericht', POS);
  assert.equal(f[0].severity, 'fehler');
  const down = async () => {
    throw new Error('ECONNREFUSED');
  };
  await assert.rejects(runAiCheck({ provider: 'ollama', fetchImpl: down }, 'Bericht', POS), /nicht erreichbar/);
});

test('KI: Claude über das SDK mit strukturierter Ausgabe', async () => {
  let params;
  class FakeClient {
    constructor(o) {
      assert.equal(o.apiKey, 'sk');
      this.beta = { messages: { create: async (p) => ((params = p), { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(AI_JSON) }] }) } };
    }
  }
  FakeClient.APIError = class extends Error {};
  FakeClient.AuthenticationError = class extends FakeClient.APIError {};
  FakeClient.RateLimitError = class extends FakeClient.APIError {};
  const f = await runAiCheck({ provider: 'claude', apiKey: 'sk', anthropic: FakeClient }, 'Bericht', POS);
  assert.equal(params.model, 'claude-opus-5-5');
  assert.equal(params.output_config.format.type, 'json_schema');
  assert.equal(f.length, 1);
});

test('KI: ohne Schlüssel und zu große Eingaben werden abgelehnt', async () => {
  await assert.rejects(runAiCheck({ provider: 'mistral' }, 'x', POS), /kein API-Schlüssel/);
  const big = 'x'.repeat(500000);
  await assert.rejects(runAiCheck({ provider: 'ollama', fetchImpl: async () => ({}) }, big, POS), /zu groß/);
  assert.deepEqual(parseJson('Antwort: {"findings":[]} Ende'), { findings: [] });
});

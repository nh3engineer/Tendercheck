'use strict';

/**
 * Plausibilitätsprüfung technischer Bericht ↔ Leistungsverzeichnis.
 *
 * Läuft vollständig lokal und regelbasiert:
 *  - Kältemittel (R-Nummern und Trivialnamen)
 *  - technische Kennwerte mit Einheit (Leistungen, Temperaturen, Volumenströme …)
 *  - Hauptkomponenten (Verdichter, Rückkühler, Gaswarnanlage …)
 *  - Stückzahlen von Komponenten
 */

const { parseNumber, positionText } = require('./model');

// ------------------------------------------------------------ Kältemittel

const REFRIGERANT_ALIASES = [
  [/\b(NH3|NH₃|Ammoniak)\b/gi, 'R717'],
  [/\b(CO2|CO₂|Kohlendioxid)\b(?![-\s]?(Emission|Ausstoß|Äquivalent|Fußabdruck|Bilanz))/gi, 'R744'],
  [/\bPropan\b/gi, 'R290'],
  [/\bIsobutan\b/gi, 'R600a'],
  [/\bPropen\b|\bPropylen\b(?!glykol)/gi, 'R1270'],
];
const R_RE = /\bR[\s-]?(\d{2,4}(?:[A-Za-z]{1,2})?|\d{4}[a-z]{2}(?:\([EZ]\))?)(?![\d,.]*\s*(?:mm|cm|m|kW|bar|°))/g;

function findRefrigerants(text) {
  const found = new Map();
  let m;
  R_RE.lastIndex = 0;
  while ((m = R_RE.exec(text))) {
    const code = 'R' + m[1].replace(/\(.*\)/, '').toUpperCase().replace(/([0-9])([A-Z]+)$/, (s, d, l) => d + l.toLowerCase());
    // R-Werte von Wärmedämmung oder Radien ausschließen
    if (/^R\d$/.test(code)) continue;
    const norm = code.replace(/YF$/i, 'yf').replace(/ZE$/i, 'ze').replace(/ZD$/i, 'zd');
    if (!found.has(norm)) found.set(norm, m.index);
  }
  for (const [re, code] of REFRIGERANT_ALIASES) {
    re.lastIndex = 0;
    const mm = re.exec(text);
    if (mm && !found.has(code)) found.set(code, mm.index);
  }
  return found;
}

// ------------------------------------------------------- Technische Kennwerte

const NUM = '[-−–]?\\d{1,3}(?:[.\\s]\\d{3})*(?:,\\d+)?|[-−–]?\\d+(?:[.,]\\d+)?';

const PARAMS = [
  { key: 'kaelteleistung', label: 'Kälteleistung', re: /Kälteleistung|Kühlleistung|Nennkälteleistung|Q[0o]\b/i, units: ['kW', 'MW'] },
  { key: 'heizleistung', label: 'Heizleistung', re: /Heizleistung|Wärmeleistung|Nennwärmeleistung/i, units: ['kW', 'MW'] },
  { key: 'elleistung', label: 'Elektrische Leistung', re: /Anschlussleistung|Leistungsaufnahme|elektrische Leistung|Antriebsleistung/i, units: ['kW'] },
  { key: 'verdampfung', label: 'Verdampfungstemperatur', re: /Verdampfungstemperatur|Verdampfungstemp\.|\bt[0o]\b/i, units: ['°C', 'K'] },
  { key: 'verfluessigung', label: 'Verflüssigungstemperatur', re: /Verflüssigungstemperatur|Kondensationstemperatur|Verflüssigungstemp\.|\btc\b/i, units: ['°C'] },
  { key: 'vorlauf', label: 'Vorlauftemperatur', re: /Vorlauftemperatur|Vorlauf\b|VL-Temperatur/i, units: ['°C'] },
  { key: 'ruecklauf', label: 'Rücklauftemperatur', re: /Rücklauftemperatur|Rücklauf\b|RL-Temperatur/i, units: ['°C'] },
  { key: 'raumtemp', label: 'Raumtemperatur', re: /Raumtemperatur|Kühlraumtemperatur|Lagertemperatur|Solltemperatur/i, units: ['°C'] },
  { key: 'aussentemp', label: 'Außentemperatur', re: /Außentemperatur|Aussentemperatur|Auslegungsaußentemperatur|Umgebungstemperatur/i, units: ['°C'] },
  { key: 'volumenstrom', label: 'Volumenstrom', re: /Volumenstrom|Durchfluss|Wassermenge/i, units: ['m³/h', 'm3/h', 'l/s', 'l/h'] },
  { key: 'luftmenge', label: 'Luftmenge', re: /Luftmenge|Luftvolumenstrom|Luftleistung/i, units: ['m³/h', 'm3/h'] },
  { key: 'schalldruck', label: 'Schalldruckpegel', re: /Schalldruckpegel|Schalldruck|\bLp[A]?\b/i, units: ['dB(A)', 'dBA', 'dB'] },
  { key: 'schallleistung', label: 'Schallleistungspegel', re: /Schallleistungspegel|Schallleistung|\bLw[A]?\b/i, units: ['dB(A)', 'dBA', 'dB'] },
  { key: 'fuellmenge', label: 'Kältemittelfüllmenge', re: /Füllmenge|Kältemittelfüllung|Kältemittelmenge|Kältemittelinhalt/i, units: ['kg', 't'] },
  { key: 'glykol', label: 'Glykolkonzentration', re: /Glykol(anteil|konzentration|gehalt)?|Frostschutz(anteil)?/i, units: ['%', 'Vol.-%', 'Vol%'] },
  { key: 'druckstufe', label: 'Druckstufe', re: /Druckstufe|zulässiger Druck|max\.? Betriebsdruck|PS\b/i, units: ['bar'] },
  { key: 'speicher', label: 'Speichervolumen', re: /Pufferspeicher|Speicher(volumen|inhalt)?|Inhalt/i, units: ['l', 'Liter', 'm³', 'm3'] },
];

function unitPattern(units) {
  return units.map((u) => u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|');
}

function sentenceAround(text, index, len) {
  const start = Math.max(0, text.lastIndexOf('\n', index) + 1, index - 120);
  let end = text.indexOf('\n', index + len);
  if (end === -1 || end - index > 160) end = Math.min(text.length, index + len + 120);
  return text.slice(start, end).trim();
}

function normUnitValue(value, unit) {
  const u = unit.replace('m3', 'm³').replace('dBA', 'dB(A)').replace('Liter', 'l');
  if (u === 'MW') return { value: value * 1000, unit: 'kW' };
  if (u === 't') return { value: value * 1000, unit: 'kg' };
  if (u === 'l/s') return { value: value * 3.6, unit: 'm³/h' };
  if (u === 'l/h') return { value: value / 1000, unit: 'm³/h' };
  if (u === 'm³' && unit !== 'm³/h') return { value: value * 1000, unit: 'l' };
  return { value, unit: u };
}

/** Kennwerte (Label + Zahl + Einheit) aus einem Text holen. */
function findParams(text) {
  const out = [];
  for (const p of PARAMS) {
    const re = new RegExp(p.re.source, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 70).split(/[\n;]/)[0];
      const valueRe = new RegExp(`(?:^|[\\s:=,(ca.von≈~]+)(${NUM})\\s*(?:(?:bis|–|-|\\/)\\s*(${NUM})\\s*)?(${unitPattern(p.units)})(?![a-zA-Z²³])`, 'i');
      const v = tail.match(valueRe);
      if (!v) continue;
      // Zwischen Label und Wert darf kein anderes Label stehen
      const between = tail.slice(0, v.index);
      if (PARAMS.some((o) => o !== p && new RegExp(o.re.source, 'i').test(between))) continue;
      const n1 = parseNumber(v[1].replace(/[−–]/, '-'));
      if (n1 == null) continue;
      const { value, unit } = normUnitValue(n1, v[3]);
      out.push({ key: p.key, label: p.label, value, unit, index: m.index, excerpt: sentenceAround(text, m.index, m[0].length) });
    }
  }
  // Temperaturpaare „Kaltwasser 6/12 °C“
  const pairRe = new RegExp(`(Kaltwasser|Kühlwasser|Sole|Heizwasser|Wasser|Glykol|Kälteträger)[^\\n\\d]{0,30}?(${NUM})\\s*\\/\\s*(${NUM})\\s*°C`, 'gi');
  let m;
  while ((m = pairRe.exec(text))) {
    const a = parseNumber(m[2].replace(/[−–]/, '-'));
    const b = parseNumber(m[3].replace(/[−–]/, '-'));
    if (a == null || b == null) continue;
    const excerpt = sentenceAround(text, m.index, m[0].length);
    const medium = m[1];
    out.push({ key: 'vorlauf', label: 'Vorlauftemperatur', value: a, unit: '°C', index: m.index, excerpt, medium });
    out.push({ key: 'ruecklauf', label: 'Rücklauftemperatur', value: b, unit: '°C', index: m.index, excerpt, medium });
  }
  return out;
}

// ------------------------------------------------------------- Komponenten

const COMPONENTS = [
  { key: 'verdichter', label: 'Verdichter', re: /verdichter|kompressor/i },
  { key: 'verfluessiger', label: 'Verflüssiger', re: /verflüssiger|kondensator/i },
  { key: 'verdampfer', label: 'Verdampfer', re: /verdampfer(?!temperatur)/i },
  { key: 'luftkuehler', label: 'Luftkühler', re: /luftkühler|umluftkühler|deckenverdampfer/i },
  { key: 'rueckkuehler', label: 'Rückkühler', re: /rückkühler|trockenkühler|hybridkühler|kühlturm|rückkühlwerk/i },
  { key: 'kaltwassersatz', label: 'Kaltwassersatz', re: /kaltwassersatz|kaltwassererzeuger|chiller/i },
  { key: 'waermepumpe', label: 'Wärmepumpe', re: /wärmepumpe/i },
  { key: 'pufferspeicher', label: 'Pufferspeicher', re: /pufferspeicher|kältespeicher|eisspeicher/i },
  { key: 'pumpe', label: 'Pumpen', re: /umwälzpumpe|pumpengruppe|kaltwasserpumpe|solepumpe|kältemittelpumpe/i },
  { key: 'waermetauscher', label: 'Wärmeübertrager', re: /wärmeübertrager|wärmetauscher/i },
  { key: 'sammler', label: 'Kältemittelsammler', re: /sammler|abscheider/i },
  { key: 'gaswarn', label: 'Gaswarnanlage', re: /gaswarn|gasdetektion|gassensor|gasmelde/i },
  { key: 'notlueftung', label: 'Notlüftung / Maschinenraumlüftung', re: /notlüftung|maschinenraumlüftung|notentlüftung/i },
  { key: 'schaltschrank', label: 'Schaltschrank', re: /schaltschrank|schaltanlage/i },
  { key: 'msr', label: 'Regelung / MSR', re: /\bMSR\b|regelung|steuerung|gebäudeleittechnik|\bGLT\b/i },
  { key: 'frequenzumrichter', label: 'Frequenzumrichter', re: /frequenzumrichter|\bFU\b/i },
  { key: 'daemmung', label: 'Dämmung', re: /dämmung|isolierung/i },
  { key: 'rohrleitung', label: 'Rohrleitungen', re: /rohrleitung/i },
  { key: 'sicherheitsventil', label: 'Sicherheitsventile', re: /sicherheitsventil/i },
  { key: 'druckpruefung', label: 'Druck- und Dichtheitsprüfung', re: /druckprüfung|festigkeitsprüfung|dichtheitsprüfung/i },
  { key: 'inbetriebnahme', label: 'Inbetriebnahme', re: /inbetriebnahme|inbetriebsetzung/i },
  { key: 'dokumentation', label: 'Dokumentation', re: /dokumentation|revisionsunterlagen|bestandsunterlagen|anlagenbuch/i },
  { key: 'wrg', label: 'Wärmerückgewinnung', re: /wärmerückgewinnung|abwärmenutzung|enthitzer/i },
  { key: 'schallschutz', label: 'Schallschutz', re: /schalldämm|schallschutz|schallhaube/i },
  { key: 'einbringung', label: 'Einbringung / Kran', re: /einbringung|kranarbeit|autokran|\bkran\b/i },
  { key: 'abtauung', label: 'Abtauung', re: /abtauung|abtauheizung/i },
];

const NEGATION_RE = /\b(kein|keine|keinen|nicht erforderlich|nicht vorgesehen|entfällt|entfallen|ohne|bauseits|bauseitig)\b/i;

function findComponents(text) {
  const found = new Map();
  for (const c of COMPONENTS) {
    const re = new RegExp(c.re.source, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const around = text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40);
      if (NEGATION_RE.test(around)) continue;
      if (!found.has(c.key)) found.set(c.key, { ...c, index: m.index, excerpt: sentenceAround(text, m.index, m[0].length) });
      break;
    }
  }
  return found;
}

const NUMBER_WORDS = { ein: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12 };

/** Stückzahlen wie „2 Verdichter“, „drei Luftkühler“, „4x Rückkühler“. */
function findCounts(text) {
  const out = new Map();
  for (const c of COMPONENTS) {
    const re = new RegExp(`(?<![\\wäöüß.,])(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})\\s*(?:x|×|Stk\\.?|Stück)?\\s+(?:[a-zäöüß-]+\\s+){0,2}?(?:[A-Za-zÄÖÜäöüß-]*?)(${c.re.source})`, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const raw = m[1].toLowerCase();
      const n = NUMBER_WORDS[raw] ?? parseInt(raw, 10);
      if (!n || n > 200) continue;
      // Jahreszahlen, Normen u. ä. ausschließen
      const before = text.slice(Math.max(0, m.index - 6), m.index);
      if (/\b(EN|DIN|ÖNORM|ISO|Nr\.?|R|DN|PN)\s*-?$/.test(before)) continue;
      if (!out.has(c.key)) out.set(c.key, { count: n, label: c.label, excerpt: sentenceAround(text, m.index, m[0].length) });
    }
  }
  return out;
}

// -------------------------------------------------------------- Prüfung

function approx(a, b) {
  const tol = Math.max(0.05, Math.abs(a) * 0.01);
  return Math.abs(a - b) <= tol;
}

function fmt(v, unit) {
  return `${Number(v).toLocaleString('de-AT', { maximumFractionDigits: 2 })} ${unit}`;
}

/**
 * @param {string} reportText Text des technischen Berichts
 * @param {object} lv geladenes LV (neues LV)
 * @param {object} [stdLv] Standard-LV (optional, nur für Hinweise)
 * @returns {{findings: Array, facts: object}}
 */
function checkPlausibility(reportText, lv) {
  const findings = [];
  let seq = 0;
  const add = (f) => findings.push({ id: `pl${++seq}`, posIds: [], ...f });

  // Positionstexte vorbereiten
  const posTexts = lv.positions.map((p) => ({ p, text: positionText(p) }));

  // 1. Kältemittel
  const repRef = findRefrigerants(reportText);
  const lvRef = new Map();
  for (const { p, text } of posTexts) {
    for (const code of findRefrigerants(text).keys()) {
      if (!lvRef.has(code)) lvRef.set(code, []);
      lvRef.get(code).push(p.id);
    }
  }
  for (const [code, idx] of repRef) {
    if (!lvRef.has(code)) {
      add({
        severity: 'fehler',
        category: 'Kältemittel',
        title: `Kältemittel ${code} aus dem Bericht kommt im LV nicht vor`,
        detail: lvRef.size ? `Im LV genannt: ${[...lvRef.keys()].join(', ')}` : 'Im LV ist kein Kältemittel genannt.',
        reportExcerpt: sentenceAround(reportText, idx, 4),
      });
    }
  }
  for (const [code, ids] of lvRef) {
    if (!repRef.has(code)) {
      add({
        severity: repRef.size ? 'fehler' : 'warnung',
        category: 'Kältemittel',
        title: `Kältemittel ${code} im LV, aber nicht im Bericht`,
        detail: repRef.size ? `Im Bericht genannt: ${[...repRef.keys()].join(', ')}` : 'Der Bericht nennt kein Kältemittel.',
        posIds: ids,
      });
    }
  }

  // 2. Kennwerte
  const repParams = findParams(reportText);
  const lvParams = [];
  for (const { p, text } of posTexts) for (const f of findParams(text)) lvParams.push({ ...f, posId: p.id, oz: p.oz });
  const keys = new Set(repParams.map((r) => r.key));
  for (const key of keys) {
    const rep = repParams.filter((r) => r.key === key);
    const repVals = rep.map((r) => r.value);
    const inLv = lvParams.filter((l) => l.key === key && l.unit === rep[0].unit);
    const label = rep[0].label;
    if (!inLv.length) {
      add({
        severity: 'hinweis',
        category: 'Kennwerte',
        title: `${label} laut Bericht ${[...new Set(repVals)].map((v) => fmt(v, rep[0].unit)).join(', ')}, im LV nicht angegeben`,
        detail: 'Prüfen, ob der Wert in der betreffenden Position ausgeschrieben werden muss.',
        reportExcerpt: rep[0].excerpt,
      });
      continue;
    }
    for (const l of inLv) {
      if (repVals.some((v) => approx(v, l.value))) continue;
      add({
        severity: new Set(repVals).size === 1 ? 'fehler' : 'warnung',
        category: 'Kennwerte',
        title: `${label}: LV-Pos. ${l.oz} nennt ${fmt(l.value, l.unit)}, Bericht ${[...new Set(repVals)].map((v) => fmt(v, l.unit)).join(' / ')}`,
        detail: l.excerpt,
        reportExcerpt: rep[0].excerpt,
        posIds: [l.posId],
      });
    }
  }

  // 3. Komponenten
  const repComp = findComponents(reportText);
  const lvComp = new Map();
  for (const { p, text } of posTexts) {
    for (const key of findComponents(text).keys()) {
      if (!lvComp.has(key)) lvComp.set(key, []);
      lvComp.get(key).push(p.id);
    }
  }
  for (const [key, c] of repComp) {
    if (!lvComp.has(key)) {
      add({
        severity: 'warnung',
        category: 'Komponenten',
        title: `${c.label}: im Bericht beschrieben, im LV keine Position gefunden`,
        reportExcerpt: c.excerpt,
      });
    }
  }
  for (const [key, ids] of lvComp) {
    if (!repComp.has(key)) {
      const c = COMPONENTS.find((x) => x.key === key);
      add({
        severity: 'hinweis',
        category: 'Komponenten',
        title: `${c.label}: im LV ausgeschrieben, im Bericht nicht erwähnt`,
        posIds: ids.slice(0, 20),
      });
    }
  }

  // 4. Stückzahlen
  const repCounts = findCounts(reportText);
  for (const [key, rc] of repCounts) {
    const c = COMPONENTS.find((x) => x.key === key);
    const re = new RegExp(c.re.source, 'i');
    const hits = lv.positions.filter(
      (p) => re.test(p.kurztext) && p.menge != null && /^(stk|st|stück|stck)\.?$/i.test(p.einheit || '')
    );
    if (!hits.length) continue;
    const sum = hits.reduce((s, p) => s + (p.menge || 0), 0);
    if (Math.abs(sum - rc.count) > 1e-6) {
      add({
        severity: 'warnung',
        category: 'Stückzahlen',
        title: `${rc.label}: Bericht ${rc.count} Stk, LV ${sum.toLocaleString('de-AT')} Stk`,
        detail: hits.map((p) => `Pos. ${p.oz}: ${p.menge} ${p.einheit}`).join(' · '),
        reportExcerpt: rc.excerpt,
        posIds: hits.map((p) => p.id),
      });
    }
  }

  const order = { fehler: 0, warnung: 1, hinweis: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    findings,
    facts: {
      refrigerants: [...repRef.keys()],
      params: repParams.map(({ key, label, value, unit }) => ({ key, label, value, unit })),
      components: [...repComp.values()].map((c) => c.label),
    },
  };
}

module.exports = { checkPlausibility, findRefrigerants, findParams, findComponents, findCounts };

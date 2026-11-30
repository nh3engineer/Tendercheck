'use strict';

/**
 * Vergleich Standard-LV ↔ neues LV.
 *
 * 1. Zuordnung über die (normalisierte) Ordnungszahl.
 * 2. Nicht zugeordnete Positionen werden über die Textähnlichkeit gepaart
 *    (z. B. wenn eine Position im neuen LV umnummeriert wurde).
 * 3. Für jedes Paar werden Kurztext, Langtext, Menge und Einheit verglichen.
 */

const { diffWordsWithSpace } = require('diff');
const { normalizeOz, normalizeText } = require('./model');

const STATUS = {
  SAME: 'gleich',
  CHANGED: 'geändert',
  MOVED: 'verschoben',
  ADDED: 'neu',
  MISSING: 'fehlt',
};

function tokens(text) {
  return normalizeText(text)
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/i)
    .filter((t) => t.length > 1);
}

/** Dice-Koeffizient über Wortmengen, 0..1. */
function similarity(a, b) {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size && !tb.size) return 1;
  if (!ta.size || !tb.size) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return (2 * common) / (ta.size + tb.size);
}

function wordDiff(a, b) {
  return diffWordsWithSpace(normalizeText(a), normalizeText(b)).map((part) => ({
    value: part.value,
    added: !!part.added,
    removed: !!part.removed,
  }));
}

function sameNumber(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(a - b) < 1e-6;
}

function normUnit(u) {
  return String(u || '')
    .toLowerCase()
    .replace(/[.\s]/g, '')
    .replace(/^(stück|stck|st)$/, 'stk')
    .replace(/^(pauschal|pschl|pa|pau)$/, 'psch')
    .replace(/^m²$/, 'm2')
    .replace(/^m³$/, 'm3')
    .replace(/^(lfm|lfdm|lm)$/, 'm');
}

function comparePair(std, neu) {
  const changes = [];
  if (normalizeText(std.kurztext) !== normalizeText(neu.kurztext)) changes.push('kurztext');
  if (normalizeText(std.langtext) !== normalizeText(neu.langtext)) changes.push('langtext');
  if (!sameNumber(std.menge, neu.menge)) changes.push('menge');
  if (normUnit(std.einheit) !== normUnit(neu.einheit)) changes.push('einheit');
  return changes;
}

/**
 * @returns {Array<{key, status, std, neu, changes, similarity}>}
 * sortiert nach OZ des neuen LV (fehlende Positionen an Standard-Stelle).
 */
function compareLvs(stdLv, newLv, options = {}) {
  const threshold = options.matchThreshold ?? 0.6;
  const stdByOz = new Map();
  for (const p of stdLv.positions) {
    const k = normalizeOz(p.oz);
    if (k && !stdByOz.has(k)) stdByOz.set(k, p);
  }
  const usedStd = new Set();
  const pairs = new Map(); // neu.id -> std
  for (const p of newLv.positions) {
    const s = stdByOz.get(normalizeOz(p.oz));
    if (s && !usedStd.has(s.id)) {
      // gleiche OZ, aber völlig anderer Inhalt: nicht automatisch paaren
      const sim = similarity(`${s.kurztext} ${s.langtext}`, `${p.kurztext} ${p.langtext}`);
      if (sim >= 0.25 || normalizeText(s.kurztext) === normalizeText(p.kurztext)) {
        pairs.set(p.id, s);
        usedStd.add(s.id);
      }
    }
  }
  // Textbasierte Zuordnung für den Rest
  const restStd = stdLv.positions.filter((s) => !usedStd.has(s.id));
  for (const p of newLv.positions) {
    if (pairs.has(p.id)) continue;
    let best = null;
    let bestSim = 0;
    for (const s of restStd) {
      if (usedStd.has(s.id)) continue;
      const kurzSim = similarity(s.kurztext, p.kurztext);
      const sim = 0.6 * kurzSim + 0.4 * similarity(s.langtext, p.langtext);
      if (sim > bestSim) {
        bestSim = sim;
        best = s;
      }
    }
    if (best && bestSim >= threshold) {
      pairs.set(p.id, best);
      usedStd.add(best.id);
    }
  }

  const rows = [];
  for (const p of newLv.positions) {
    const s = pairs.get(p.id);
    if (!s) {
      rows.push({ key: `n:${p.id}`, status: STATUS.ADDED, std: null, neu: p, changes: [], similarity: 0 });
      continue;
    }
    const changes = comparePair(s, p);
    const moved = normalizeOz(s.oz) !== normalizeOz(p.oz);
    let status = STATUS.SAME;
    if (changes.length) status = STATUS.CHANGED;
    else if (moved) status = STATUS.MOVED;
    if (moved) changes.unshift('oz');
    rows.push({
      key: `p:${p.id}`,
      status,
      std: s,
      neu: p,
      changes,
      similarity: similarity(`${s.kurztext} ${s.langtext}`, `${p.kurztext} ${p.langtext}`),
      diff: changes.length
        ? {
            kurztext: changes.includes('kurztext') ? wordDiff(s.kurztext, p.kurztext) : null,
            langtext: changes.includes('langtext') ? wordDiff(s.langtext, p.langtext) : null,
          }
        : null,
    });
  }
  // Fehlende Standardpositionen hinter der passenden OZ einsortieren
  const cmp = (a, b) => normalizeOz(a).localeCompare(normalizeOz(b), 'de', { numeric: true });
  for (const s of stdLv.positions) {
    if (usedStd.has(s.id)) continue;
    const row = { key: `s:${s.id}`, status: STATUS.MISSING, std: s, neu: null, changes: [], similarity: 0 };
    let idx = rows.length;
    for (let i = 0; i < rows.length; i++) {
      if (cmp((rows[i].neu || rows[i].std).oz, s.oz) > 0) {
        idx = i;
        break;
      }
    }
    rows.splice(idx, 0, row);
  }
  return rows;
}

function summarize(rows) {
  const counts = { gleich: 0, 'geändert': 0, verschoben: 0, neu: 0, fehlt: 0 };
  for (const r of rows) counts[r.status]++;
  return counts;
}

module.exports = { compareLvs, summarize, similarity, wordDiff, STATUS, normUnit };

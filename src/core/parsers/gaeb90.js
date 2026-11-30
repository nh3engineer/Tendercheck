'use strict';

/**
 * GAEB 90 (D81 bis D86), Festformat mit 80 Zeichen je Satz.
 *
 *   Spalte 1–2   Satzart
 *   Spalte 3–74  Daten
 *   Spalte 75–80 Satznummer
 *
 * Ausgewertete Satzarten:
 *   11 Beginn LV-Bereich (OZ)        12 Bezeichnung LV-Bereich
 *   21 Position (OZ, Menge, Einheit) 25 Kurztext   26 Langtext
 *   31 Ende LV-Bereich
 *
 * Nur Lesen; Änderungen werden als Excel gespeichert.
 */

const { makePosition } = require('../model');

function decode(buffer) {
  // GAEB 90 ist meist in Codepage 437/850 oder Latin-1 kodiert.
  const latin = buffer.toString('latin1');
  const map = { '\x81': 'ü', '\x84': 'ä', '\x94': 'ö', '\x9a': 'Ü', '\x8e': 'Ä', '\x99': 'Ö', '\xe1': 'ß', '\xf8': '°', '\xfd': '²', '\xe6': 'µ' };
  if (/[\x81\x84\x94\x9a\x8e\x99]/.test(latin)) return latin.replace(/[\x81\x84\x94\x9a\x8e\x99\xe1\xf8\xfd\xe6]/g, (c) => map[c]);
  return latin;
}

/** OZ aus Spalte 3–11 in Ebenen zerlegen (Leerzeichen oder Ebenenmaske). */
function formatOz(raw, mask) {
  const s = raw.replace(/\s+$/, '');
  if (mask && mask.length >= s.length) {
    const parts = [];
    let cur = '';
    let last = null;
    for (let i = 0; i < s.length; i++) {
      const m = mask[i];
      if (last !== null && m !== last && cur) {
        parts.push(cur.trim());
        cur = '';
      }
      cur += s[i];
      last = m;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts.filter(Boolean).join('.');
  }
  return s.trim().split(/\s+/).join('.');
}

function parseGaeb90(buffer, filePath) {
  const lines = decode(buffer).split(/\r?\n/).filter((l) => l.length >= 2);
  if (!lines.length || !/^\d\d/.test(lines[0])) throw new Error('Keine gültige GAEB-90-Datei.');
  // OZ-Maske (z. B. "1122PPPPI") steht im Vorsatz (Satzart 00), falls vorhanden.
  let mask = null;
  const head = lines.find((l) => l.startsWith('00'));
  if (head) {
    const m = head.match(/\b([1-9]{1,4}P{1,4}I?)\b/);
    if (m) mask = m[1].padEnd(9, ' ');
  }
  const positions = [];
  const path = [];
  let bereich = null;
  let current = null;
  let mode = null;
  for (const line of lines) {
    const sa = line.slice(0, 2);
    const data = line.length > 74 ? line.slice(2, 74) : line.slice(2);
    if (sa === '11') {
      bereich = formatOz(line.slice(2, 11), mask);
      const depth = bereich.split('.').length;
      path.length = Math.max(0, depth - 1);
      path.push(bereich);
      current = null;
    } else if (sa === '12' && path.length) {
      path[path.length - 1] = `${bereich} ${data.trim()}`.trim();
    } else if (sa === '21') {
      const oz = formatOz(line.slice(2, 11), mask);
      let menge = null;
      const mRaw = line.slice(23, 34);
      if (/^\s*\d+\s*$/.test(mRaw)) menge = parseInt(mRaw, 10) / 1000;
      let einheit = line.slice(34, 38).trim();
      if (menge == null) {
        const alt = data.match(/(\d{4,11})\s*([A-Za-zäöü²³.]{1,4})\s*$/);
        if (alt) {
          menge = parseInt(alt[1], 10) / 1000;
          einheit = alt[2];
        }
      }
      current = makePosition({ oz, kurztext: '', langtext: '', menge, einheit, path: [...path] });
      positions.push(current);
      mode = null;
    } else if (sa === '25' && current) {
      current.kurztext = [current.kurztext, data.trim()].filter(Boolean).join(' ');
      mode = 'kurz';
    } else if (sa === '26' && current) {
      current.langtext = [current.langtext, data.replace(/\s+$/, '')].filter((x) => x !== '').join('\n');
      mode = 'lang';
    } else if (sa === '31') {
      path.pop();
      current = null;
    }
  }
  if (!positions.length) throw new Error('In der GAEB-90-Datei wurden keine Positionen (Satzart 21) gefunden.');
  for (const p of positions) {
    if (!p.kurztext && p.langtext) p.kurztext = p.langtext.split('\n')[0];
  }
  return {
    format: 'gaeb90',
    formatLabel: 'GAEB 90',
    title: '',
    positions,
    writable: false,
    handle: null,
    warnings: ['GAEB-90-Dateien werden gelesen; Korrekturen werden als Excel gespeichert.'],
  };
}

module.exports = { parseGaeb90 };

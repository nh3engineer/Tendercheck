'use strict';

/**
 * Gemeinsames Datenmodell für Leistungsverzeichnisse.
 *
 * Ein LV besteht aus einer flachen Liste von Positionen. Die Gliederung
 * (Lose, Titel, Untertitel) steckt in `path` als Liste von Überschriften.
 *
 * Position = {
 *   id:        eindeutige ID innerhalb des Dokuments
 *   oz:        Ordnungszahl wie im Dokument, z. B. "01.02.0010"
 *   kurztext:  Kurztext / Bezeichnung
 *   langtext:  Langtext (Absätze mit \n getrennt)
 *   menge:     Zahl oder null
 *   einheit:   Mengeneinheit, z. B. "Stk", "m", "psch"
 *   path:      Überschriften der übergeordneten Gliederungsebenen
 *   ref:       interne Referenz für das Zurückschreiben in die Quelldatei
 * }
 */

let counter = 0;
function newId(prefix = 'p') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

/** Normalisiert eine Ordnungszahl, damit "01.02.0010" und "1.2.10" gleich sind. */
function normalizeOz(oz) {
  if (oz == null) return '';
  const parts = String(oz)
    .trim()
    .replace(/\s+/g, '')
    .split(/[.\-/]/)
    .filter((p) => p !== '');
  return parts
    .map((p) => (/^\d+$/.test(p) ? String(parseInt(p, 10)) : p.toUpperCase()))
    .join('.');
}

/** Whitespace vereinheitlichen, für Vergleiche. */
function normalizeText(text) {
  return String(text || '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Deutsche oder englische Zahlenschreibweise in eine Zahl umwandeln. */
function parseNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim().replace(/\s/g, '');
  if (!s) return null;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+,\d+$/.test(s)) s = s.replace(',', '.');
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function formatNumber(n) {
  if (n == null || n === '') return '';
  return Number(n).toLocaleString('de-AT', { maximumFractionDigits: 3 });
}

function makePosition(fields) {
  return {
    id: fields.id || newId(),
    oz: fields.oz ? String(fields.oz).trim() : '',
    kurztext: normalizeText(fields.kurztext),
    langtext: normalizeText(fields.langtext),
    menge: parseNumber(fields.menge),
    einheit: fields.einheit ? String(fields.einheit).trim() : '',
    path: fields.path || [],
    ref: fields.ref,
  };
}

/** Text einer Position für Volltextprüfungen. */
function positionText(p) {
  return [p.kurztext, p.langtext].filter(Boolean).join('\n');
}

module.exports = {
  newId,
  normalizeOz,
  normalizeText,
  parseNumber,
  formatNumber,
  makePosition,
  positionText,
};

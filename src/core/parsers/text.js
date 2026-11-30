'use strict';

/**
 * Text aus PDF, Word (.docx) und Textdateien lesen und daraus – soweit
 * möglich – LV-Positionen erkennen. Wird auch für den technischen Bericht
 * verwendet.
 */

const path = require('path');
const { pathToFileURL } = require('url');
const mammoth = require('mammoth');
const { makePosition } = require('../model');

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    const entry = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjsPromise = import(pathToFileURL(entry).href).then((mod) => {
      const worker = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
      mod.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
      return mod;
    });
  }
  return pdfjsPromise;
}

async function pdfToText(buffer) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    // Textstücke nach y-Position zu Zeilen gruppieren
    const lines = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = Math.round(item.transform[5]);
      const x = item.transform[4];
      let line = lines.find((l) => Math.abs(l.y - y) <= 2);
      if (!line) {
        line = { y, parts: [] };
        lines.push(line);
      }
      line.parts.push({ x, str: item.str, w: item.width });
    }
    lines.sort((a, b) => b.y - a.y);
    const text = lines
      .map((l) => {
        l.parts.sort((a, b) => a.x - b.x);
        let out = '';
        let lastEnd = null;
        for (const p of l.parts) {
          if (lastEnd != null && p.x - lastEnd > 1 && !out.endsWith(' ')) out += ' ';
          out += p.str;
          lastEnd = p.x + (p.w || 0);
        }
        return out.trim();
      })
      .filter(Boolean)
      .join('\n');
    pages.push(text);
  }
  await doc.destroy();
  return pages.join('\n');
}

async function docxToText(buffer) {
  const res = await mammoth.extractRawText({ buffer });
  return res.value.replace(/\n{2,}/g, '\n');
}

async function fileToText(buffer, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return pdfToText(buffer);
  if (ext === '.docx' || ext === '.docm') return docxToText(buffer);
  let text = buffer.toString('utf8');
  if (text.includes('�')) text = buffer.toString('latin1');
  return text;
}

// -------------------------------------------------------- Positionserkennung

const UNITS =
  'Stk\\.?|St\\.?|Stück|Stck\\.?|m|m2|m²|m3|m³|lfm|lfdm|psch\\.?|pschl\\.?|PA|pau\\.?|kg|t|h|Std\\.?|l|Satz|Sätze|Pkt|Wo|Mon|Tag|Tage|Ifm|lm|VE|Paar|Set';
const QTY_RE = new RegExp(`(?:^|\\s)(\\d{1,3}(?:\\.\\d{3})*(?:,\\d+)?|\\d+(?:[.,]\\d+)?)\\s*(${UNITS})(?=\\s|$)`, 'i');
const OZ_RE = /^((?:\d{1,4}|[A-Z])(?:[.](?:\d{1,5}|[A-Z])){1,5}\.?)\s+(\S.*)$/;
const DATE_RE = /^\d{1,2}\.\d{1,2}\.(\d{2}|\d{4})$/;
const NOISE_RE = /^(seite\s+\d+(\s*(von|\/)\s*\d+)?|\d+\s*\/\s*\d+|übertrag|summe|zwischensumme|gesamt(summe)?|ep\s*gp|einheitspreis|gesamtpreis)\b/i;

function looksLikeOz(oz) {
  const clean = oz.replace(/\.$/, '');
  if (DATE_RE.test(clean)) return false;
  const parts = clean.split('.');
  return parts.length >= 2 && parts.length <= 6;
}

/** Zeilen eines Textes in Positionen gliedern. */
function textToPositions(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l && !NOISE_RE.test(l));
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const m = line.match(OZ_RE);
    if (m && looksLikeOz(m[1])) {
      current = { oz: m[1].replace(/\.$/, ''), first: m[2], lines: [] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }

  const positions = [];
  const path = [];
  for (const b of blocks) {
    let first = b.first;
    let menge = null;
    let einheit = '';
    const takeQty = (str) => {
      const q = str.match(QTY_RE);
      if (!q) return str;
      menge = q[1];
      einheit = q[2];
      return (str.slice(0, q.index) + str.slice(q.index + q[0].length)).trim();
    };
    first = takeQty(first);
    const rest = [];
    for (const l of b.lines) {
      if (menge == null && QTY_RE.test(l) && l.replace(QTY_RE, '').replace(/[\d.,€\s]/g, '').length < 3) {
        takeQty(l);
        continue;
      }
      rest.push(l);
    }
    // Preis-Platzhalter wie "......" entfernen
    const clean = (s) => s.replace(/[._]{4,}/g, '').replace(/\s+€?\s*$/, '').trim();
    const kurz = clean(first);
    const lang = rest.map(clean).filter(Boolean).join('\n');
    if (menge == null && !lang) {
      const depth = b.oz.split('.').length;
      path.length = Math.max(0, depth - 1);
      path.push(`${b.oz} ${kurz}`.trim());
      continue;
    }
    positions.push(makePosition({ oz: b.oz, kurztext: kurz, langtext: lang, menge, einheit, path: [...path] }));
  }
  return positions;
}

async function parseTextLv(buffer, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const text = await fileToText(buffer, filePath);
  const positions = textToPositions(text);
  if (!positions.length) {
    throw new Error('In der Datei wurden keine LV-Positionen mit Ordnungszahl erkannt.');
  }
  const label = ext === '.pdf' ? 'PDF' : ext.startsWith('.doc') ? 'Word' : 'Text';
  return {
    format: 'text',
    formatLabel: `${label} (Positionen erkannt)`,
    title: path.basename(filePath),
    positions,
    writable: false,
    handle: null,
    warnings: [
      `${label}-Dateien können nicht direkt geändert werden. Korrekturen werden als Excel-Datei gespeichert.`,
    ],
  };
}

module.exports = { fileToText, textToPositions, parseTextLv, pdfToText };

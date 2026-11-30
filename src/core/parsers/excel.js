'use strict';

/**
 * Excel-LVs (.xlsx, .xlsm, .xls, .csv, .ods).
 *
 * Die Spalten werden über die Kopfzeile erkannt (OZ/Pos., Kurztext,
 * Langtext, Menge, Einheit). .xlsx/.xlsm werden mit ExcelJS gelesen und
 * formaterhaltend zurückgeschrieben; ältere Formate werden gelesen und als
 * .xlsx gespeichert.
 */

const ExcelJS = require('exceljs');
const XLSX = require('xlsx');
const { makePosition } = require('../model');

const HEADER_PATTERNS = {
  oz: /^(oz|o\.z\.|pos\.?|pos\.?\s*-?nr\.?|position(snummer)?|ordnungszahl|lv-?pos(ition)?|nr\.?)$/i,
  kurztext: /^(kurztext|bezeichnung|leistung|leistungsbeschreibung|beschreibung|text|positionstext|kurzbezeichnung)$/i,
  langtext: /^(langtext|detailtext|langbeschreibung|ausführliche beschreibung)$/i,
  menge: /^(menge|anzahl|lv-?menge|qty|vordersatz)$/i,
  einheit: /^(einheit|me|eh|mengeneinheit|einh\.?)$/i,
};

function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.text != null) return String(v.text);
    if (v.result != null) return String(v.result);
    if (v instanceof Date) return v.toLocaleDateString('de-AT');
    return '';
  }
  return String(v);
}

/** Kopfzeile und Spaltenzuordnung in einem Zeilen-Array finden. */
function detectColumns(rows) {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const row = rows[r] || [];
    const cols = {};
    row.forEach((v, c) => {
      const t = cellText(v).trim().replace(/\s+/g, ' ');
      for (const [key, re] of Object.entries(HEADER_PATTERNS)) {
        if (cols[key] == null && re.test(t)) cols[key] = c;
      }
    });
    const hits = Object.keys(cols).length;
    if (hits >= 2 && (cols.oz != null || cols.kurztext != null)) return { headerRow: r, cols };
  }
  return null;
}

function rowsToPositions(rows, detected, rowNumberOf) {
  const { headerRow, cols } = detected;
  const get = (row, key) => (cols[key] == null ? '' : cellText(row[cols[key]]).trim());
  const positions = [];
  const path = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const oz = get(row, 'oz');
    const kurz = get(row, 'kurztext');
    const lang = get(row, 'langtext');
    const menge = get(row, 'menge');
    const einheit = get(row, 'einheit');
    if (!oz && !kurz && !lang) continue;
    if (!oz && positions.length && (kurz || lang) && !menge) {
      // Folgezeile: Text gehört zur vorigen Position
      const prev = positions[positions.length - 1];
      prev.langtext = [prev.langtext, kurz, lang].filter(Boolean).join('\n');
      prev.ref.extraRows = (prev.ref.extraRows || 0) + 1;
      continue;
    }
    if (oz && !menge && !einheit && !lang) {
      // Gliederungsüberschrift (Titel)
      const depth = oz.split('.').filter(Boolean).length;
      path.length = Math.max(0, depth - 1);
      path.push(`${oz} ${kurz}`.trim());
      continue;
    }
    positions.push(
      makePosition({
        oz,
        kurztext: kurz,
        langtext: lang,
        menge,
        einheit,
        path: [...path],
        ref: { row: rowNumberOf(r) },
      })
    );
  }
  return positions;
}

async function parseXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  for (const ws of wb.worksheets) {
    const rows = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const vals = [];
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        vals[c - 1] = cell.value;
      });
      rows[n - 1] = vals;
    });
    const detected = detectColumns(rows);
    if (!detected) continue;
    const positions = rowsToPositions(rows, detected, (r) => r + 1);
    if (!positions.length) continue;
    return {
      format: 'xlsx',
      formatLabel: 'Excel (.xlsx)',
      title: ws.name,
      positions,
      writable: true,
      handle: { wb, ws, cols: detected.cols, headerRow: detected.headerRow + 1, allRows: positions.map((p) => p.ref) },
    };
  }
  throw new Error('Keine LV-Tabelle gefunden. Erwartet wird eine Kopfzeile mit z. B. „OZ“, „Kurztext“, „Menge“, „Einheit“.');
}

function parseLegacy(buffer, ext) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
    const detected = detectColumns(rows);
    if (!detected) continue;
    const positions = rowsToPositions(rows, detected, (r) => r + 1);
    if (!positions.length) continue;
    return {
      format: 'table',
      formatLabel: `Tabelle (${ext})`,
      title: name,
      positions,
      writable: false,
      handle: null,
    };
  }
  throw new Error('Keine LV-Tabelle gefunden. Erwartet wird eine Kopfzeile mit z. B. „OZ“, „Kurztext“, „Menge“, „Einheit“.');
}

async function parseExcel(buffer, ext) {
  if (ext === '.xlsx' || ext === '.xlsm') return parseXlsx(buffer);
  return parseLegacy(buffer, ext);
}

/**
 * Änderungen in die Arbeitsmappe zurückschreiben.
 * Reihenfolge der Positionen in lv.positions bestimmt, wo neue Zeilen landen.
 */
async function serializeXlsx(lv) {
  const { wb, ws, cols } = lv.handle;
  const set = (rowNo, key, value) => {
    if (cols[key] == null) return;
    ws.getRow(rowNo).getCell(cols[key] + 1).value = value === '' ? null : value;
  };
  const kept = new Set();
  for (const p of lv.positions) {
    if (!p.ref || p.ref.row == null) continue;
    kept.add(p.ref.row);
    set(p.ref.row, 'oz', p.oz);
    if (cols.langtext == null) {
      // Ohne Langtext-Spalte steht alles im Kurztext
      set(p.ref.row, 'kurztext', [p.kurztext, p.langtext].filter(Boolean).join('\n'));
    } else {
      set(p.ref.row, 'kurztext', p.kurztext);
      set(p.ref.row, 'langtext', p.langtext);
    }
    set(p.ref.row, 'menge', p.menge == null ? '' : p.menge);
    set(p.ref.row, 'einheit', p.einheit);
  }

  // Operationen sammeln: Löschen und Einfügen
  const ops = [];
  for (const row of lv.handle.allRows || []) {
    if (!kept.has(row.row)) ops.push({ type: 'del', row: row.row, count: 1 + (row.extraRows || 0) });
  }
  let anchor = lv.handle.headerRow || 1;
  let seq = 0;
  for (const p of lv.positions) {
    if (p.ref && p.ref.row != null) {
      anchor = p.ref.row + (p.ref.extraRows || 0);
      continue;
    }
    ops.push({ type: 'ins', row: anchor, seq: seq++, pos: p });
  }
  // absteigend abarbeiten, damit Zeilennummern davor gültig bleiben
  ops.sort((a, b) => b.row - a.row || (a.type === b.type ? (b.seq || 0) - (a.seq || 0) : a.type === 'ins' ? -1 : 1));
  for (const op of ops) {
    if (op.type === 'del') ws.spliceRows(op.row, op.count);
    else {
      const values = [];
      const put = (key, v) => {
        if (cols[key] != null) values[cols[key] + 1] = v;
      };
      put('oz', op.pos.oz);
      if (cols.langtext == null) put('kurztext', [op.pos.kurztext, op.pos.langtext].filter(Boolean).join('\n'));
      else {
        put('kurztext', op.pos.kurztext);
        put('langtext', op.pos.langtext);
      }
      put('menge', op.pos.menge);
      put('einheit', op.pos.einheit);
      ws.insertRow(op.row + 1, values, 'i');
    }
  }
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, failed: [] };
}

/** Neue, schlichte Arbeitsmappe aus beliebigen Positionen erzeugen. */
async function positionsToXlsx(positions, title = 'LV') {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Tendercheck';
  const ws = wb.addWorksheet(title.slice(0, 30) || 'LV');
  ws.columns = [
    { header: 'OZ', key: 'oz', width: 16 },
    { header: 'Kurztext', key: 'kurztext', width: 50 },
    { header: 'Langtext', key: 'langtext', width: 90 },
    { header: 'Menge', key: 'menge', width: 12 },
    { header: 'Einheit', key: 'einheit', width: 10 },
  ];
  ws.getRow(1).font = { bold: true };
  let lastPath = '';
  for (const p of positions) {
    const pathText = (p.path || []).join(' / ');
    if (pathText && pathText !== lastPath) {
      const heading = p.path[p.path.length - 1] || '';
      const m = heading.match(/^(\S+)\s+(.*)$/);
      const r = ws.addRow({ oz: m ? m[1] : '', kurztext: m ? m[2] : heading });
      r.font = { bold: true };
      lastPath = pathText;
    }
    const r = ws.addRow({ oz: p.oz, kurztext: p.kurztext, langtext: p.langtext, menge: p.menge, einheit: p.einheit });
    r.alignment = { wrapText: true, vertical: 'top' };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { parseExcel, serializeXlsx, positionsToXlsx, detectColumns };

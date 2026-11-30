'use strict';

const fs = require('fs/promises');
const path = require('path');
const { parseGaeb, serializeGaeb } = require('./gaeb');
const { parseExcel, serializeXlsx, positionsToXlsx } = require('./excel');
const { parseTextLv, fileToText } = require('./text');

const GAEB_EXT = /^\.(x8[1-6]|d8[1-6]|p8[1-6]|xml|onlv)$/i;
const EXCEL_EXT = /^\.(xlsx|xlsm|xls|csv|ods)$/i;
const TEXT_EXT = /^\.(pdf|docx|docm|txt)$/i;

const LV_EXTENSIONS = ['x81', 'x82', 'x83', 'x84', 'x85', 'x86', 'xml', 'xlsx', 'xlsm', 'xls', 'csv', 'ods', 'pdf', 'docx', 'txt'];
const REPORT_EXTENSIONS = ['pdf', 'docx', 'docm', 'txt'];

function isSupported(filePath) {
  const ext = path.extname(filePath);
  return GAEB_EXT.test(ext) || EXCEL_EXT.test(ext) || TEXT_EXT.test(ext);
}

async function loadLv(filePath) {
  const buffer = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  let lv;
  if (/^\.d8\d$/i.test(ext)) {
    throw new Error('GAEB 90 (D8x) wird noch nicht unterstützt. Bitte als GAEB DA XML (X8x) exportieren.');
  } else if (GAEB_EXT.test(ext) || (ext === '.xml' && buffer.slice(0, 400).toString().includes('<GAEB'))) {
    lv = parseGaeb(buffer, filePath);
  } else if (EXCEL_EXT.test(ext)) {
    lv = await parseExcel(buffer, ext);
  } else if (TEXT_EXT.test(ext)) {
    lv = await parseTextLv(buffer, filePath);
  } else {
    throw new Error(`Dateiformat ${ext || '(ohne Endung)'} wird nicht unterstützt.`);
  }
  lv.filePath = filePath;
  lv.fileName = path.basename(filePath);
  lv.warnings = lv.warnings || [];
  return lv;
}

/** Endung, in der ein LV gespeichert werden kann. */
function saveExtension(lv) {
  if (lv.format === 'gaeb') return path.extname(lv.filePath);
  if (lv.format === 'xlsx') return path.extname(lv.filePath);
  return '.xlsx';
}

/** Vorschlag für den Namen der Arbeitskopie: "<Name>_geprüft.<ext>". */
function workingCopyPath(lv, suffix = '_geprüft') {
  const dir = path.dirname(lv.filePath);
  const base = path.basename(lv.filePath, path.extname(lv.filePath)).replace(new RegExp(`${suffix}$`), '');
  return path.join(dir, base + suffix + saveExtension(lv));
}

async function serializeLv(lv) {
  if (lv.format === 'gaeb') return serializeGaeb(lv);
  if (lv.format === 'xlsx') return serializeXlsx(lv);
  return { buffer: await positionsToXlsx(lv.positions, lv.title), failed: [] };
}

/**
 * Speichert das LV und lädt es neu, damit interne Referenzen (Zeilen,
 * XML-Knoten) zur gespeicherten Datei passen. IDs bleiben erhalten.
 */
async function saveLv(lv, targetPath) {
  const { buffer, failed } = await serializeLv(lv);
  await fs.writeFile(targetPath, buffer);
  const reloaded = await loadLv(targetPath);
  if (reloaded.positions.length === lv.positions.length) {
    reloaded.positions.forEach((p, i) => {
      p.id = lv.positions[i].id;
    });
  }
  reloaded.originalPath = lv.originalPath || lv.filePath;
  return { lv: reloaded, failed };
}

module.exports = {
  loadLv,
  saveLv,
  serializeLv,
  workingCopyPath,
  isSupported,
  fileToText,
  LV_EXTENSIONS,
  REPORT_EXTENSIONS,
};

'use strict';

/** Projektordner durchsuchen und Dateien zuordnen (Standard-LV, neues LV, Bericht). */

const fs = require('fs');
const path = require('path');

const LV_RE = /\.(x8[1-6]|d8[1-6]|onlv|xml|xlsx|xlsm|xls|csv|ods|pdf|docx|txt)$/i;
const REPORT_RE = /\.(pdf|docx|docm|txt)$/i;
const STANDARD_NAME = /standard|muster[-_ ]?lv|vorlage|template|stamm[-_ ]?lv/i;
const REPORT_NAME = /bericht|erläuterung|erlaeuterung|beschreibung|technisch|konzept/i;
const PRIORITY = { x83: 0, x84: 0, x86: 0, x81: 1, x82: 1, x85: 1, xml: 1, xlsx: 2, xlsm: 2, xls: 3, ods: 3, csv: 4, docx: 5, pdf: 6, txt: 7 };

function listFiles(dir, depth = 0, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('~$')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 2) listFiles(full, depth + 1, out);
    } else if (LV_RE.test(e.name)) {
      let stat = null;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      out.push({ path: full, name: e.name, rel: path.relative(dir, full), mtime: stat.mtimeMs, size: stat.size });
    }
  }
  return out;
}

function ext(f) {
  return path.extname(f.name).slice(1).toLowerCase();
}

function scanProject(folder, standardFolder) {
  const files = listFiles(folder).map((f) => ({ ...f, rel: path.relative(folder, f.path) }));
  const stdFiles = standardFolder && fs.existsSync(standardFolder) && path.resolve(standardFolder) !== path.resolve(folder)
    ? listFiles(standardFolder).map((f) => ({ ...f, rel: f.path, fromStandardFolder: true }))
    : [];

  const isCopy = (f) => /_geprüft\.[^.]+$/i.test(f.name);
  const reports = files.filter((f) => REPORT_RE.test(f.name) && REPORT_NAME.test(f.name));
  const lvs = files.filter((f) => !reports.includes(f) && !isCopy(f));
  const sortLv = (a, b) => (PRIORITY[ext(a)] ?? 9) - (PRIORITY[ext(b)] ?? 9) || b.mtime - a.mtime;

  const stdCandidates = [
    ...lvs.filter((f) => STANDARD_NAME.test(f.name)).sort(sortLv),
    ...stdFiles.filter((f) => !REPORT_NAME.test(f.name)).sort(sortLv),
  ];
  const newCandidates = lvs.filter((f) => !STANDARD_NAME.test(f.name)).sort(sortLv);

  return {
    folder,
    files: [...files, ...stdFiles],
    suggestion: {
      standard: stdCandidates[0]?.path || null,
      neu: newCandidates.find((f) => f.path !== stdCandidates[0]?.path)?.path || null,
      report: reports.sort((a, b) => b.mtime - a.mtime)[0]?.path || null,
    },
    workingCopies: files.filter(isCopy).map((f) => f.path),
  };
}

module.exports = { scanProject };

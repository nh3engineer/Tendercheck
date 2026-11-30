'use strict';

/**
 * Prüfsitzung: hält Standard-LV, neues LV (Arbeitskopie), Bericht und alle
 * Ergebnisse. Unabhängig von Electron, damit sie testbar bleibt.
 */

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const { loadLv, saveLv, workingCopyPath, fileToText } = require('./parsers');
const { compareLvs, summarize } = require('./compare');
const { checkPlausibility } = require('./plausibility');
const { applyReplacements } = require('./spell');
const { makePosition, normalizeOz } = require('./model');
const { runAiCheck, PROVIDERS } = require('./ai');

/** Positionen ohne interne Referenzen (für IPC/JSON). */
function plain(p) {
  if (!p) return null;
  const { ref, ...rest } = p;
  return rest;
}

class ReviewSession {
  /**
   * @param {object} deps
   * @param {(positions) => Promise<Array>} deps.checkSpelling
   */
  constructor(deps) {
    this.checkSpelling = deps.checkSpelling;
    this.reset();
  }

  reset() {
    this.stdLv = null;
    this.newLv = null;
    this.reportText = '';
    this.reportPath = null;
    this.rows = [];
    this.spelling = [];
    this.autoFixes = [];
    this.ignored = new Set();
    this.plausibility = { findings: [], facts: null };
    this.aiFindings = [];
    this.aiRun = null;
    this.workingPath = null;
    this.log = [];
  }

  // ----------------------------------------------------------- Laden

  /**
   * @param {object} opts
   * @param {string} opts.standardPath
   * @param {string} opts.newPath
   * @param {string} [opts.reportPath]
   * @param {boolean} [opts.autoCorrect=true]
   * @param {boolean} [opts.fromOriginal=false] vorhandene Arbeitskopie ignorieren
   * @param {string[]} [opts.ignoredWords]
   */
  async start(opts) {
    this.reset();
    for (const w of opts.ignoredWords || []) this.ignored.add(w);
    this.stdLv = await loadLv(opts.standardPath);

    // Arbeitskopie: <Name>_geprüft.<ext> neben dem neuen LV
    const original = await loadLv(opts.newPath);
    const isCopy = /_geprüft\.[^.]+$/i.test(opts.newPath);
    this.workingPath = isCopy ? opts.newPath : workingCopyPath(original);
    let resumed = false;
    if (!isCopy && !opts.fromOriginal && fsSync.existsSync(this.workingPath)) {
      this.newLv = await loadLv(this.workingPath);
      resumed = true;
    } else {
      this.newLv = original;
    }
    this.newLv.originalPath = isCopy ? this.newLv.originalPath || opts.newPath : opts.newPath;

    if (opts.reportPath) {
      this.reportPath = opts.reportPath;
      this.reportText = await fileToText(await fs.readFile(opts.reportPath), opts.reportPath);
    }

    this.recompare();
    await this.recheckSpelling();
    if (opts.autoCorrect !== false && !resumed) this.applyAutoCorrections();
    this.recheckPlausibility();
    await this.persist();
    return { resumed };
  }

  // ----------------------------------------------------------- Prüfungen

  recompare() {
    this.rows = compareLvs(this.stdLv, this.newLv);
  }

  async recheckSpelling(positions) {
    const list = positions || this.newLv.positions;
    const issues = (await this.checkSpelling(list.map(plain))).filter((i) => !this.ignored.has(i.word));
    if (positions) {
      const ids = new Set(positions.map((p) => p.id));
      this.spelling = this.spelling.filter((i) => !ids.has(i.posId)).concat(issues);
      const order = new Map(this.newLv.positions.map((p, i) => [p.id, i]));
      this.spelling.sort((a, b) => order.get(a.posId) - order.get(b.posId) || a.start - b.start);
    } else {
      this.spelling = issues;
    }
  }

  recheckPlausibility() {
    this.plausibility = this.reportText
      ? checkPlausibility(this.reportText, this.newLv)
      : { findings: [], facts: null };
  }

  /** Sichere Korrekturen automatisch übernehmen. */
  applyAutoCorrections() {
    const byField = new Map();
    for (const issue of this.spelling) {
      if (!issue.auto) continue;
      const key = `${issue.posId}|${issue.field}`;
      if (!byField.has(key)) byField.set(key, []);
      byField.get(key).push(issue);
    }
    for (const [key, issues] of byField) {
      const [posId, field] = key.split('|');
      const pos = this.findNew(posId);
      if (!pos) continue;
      const before = pos[field];
      pos[field] = applyReplacements(
        before,
        issues.map((i) => ({ start: i.start, end: i.end, replacement: i.suggestions[0] }))
      );
      for (const i of issues) {
        this.autoFixes.push({
          id: `af${this.autoFixes.length + 1}`,
          posId,
          oz: pos.oz,
          field,
          from: i.word,
          to: i.suggestions[0],
          undone: false,
        });
      }
    }
    const fixed = new Set(this.autoFixes.map((f) => f.posId));
    this.spelling = this.spelling.filter((i) => !(i.auto && fixed.has(i.posId)));
    if (this.autoFixes.length) this.recompare();
  }

  /** Optionale KI-Prüfung; Fehler werden im Ergebnis vermerkt, nicht geworfen. */
  async runAi(cfg) {
    const label = (PROVIDERS[cfg.provider] || PROVIDERS.mistral).label;
    const started = new Date().toISOString();
    try {
      this.aiFindings = await runAiCheck(cfg, this.reportText, this.newLv.positions);
      this.aiRun = { provider: label, model: cfg.model || (PROVIDERS[cfg.provider] || PROVIDERS.mistral).defaultModel, time: started, error: null };
    } catch (err) {
      this.aiRun = { provider: label, time: started, error: err.message };
    }
    return this.aiRun;
  }

  // ----------------------------------------------------------- Bearbeiten

  findNew(id) {
    return this.newLv.positions.find((p) => p.id === id) || null;
  }

  findStd(id) {
    return this.stdLv.positions.find((p) => p.id === id) || null;
  }

  async afterChange(changedPositions, note) {
    this.recompare();
    if (changedPositions && changedPositions.length) await this.recheckSpelling(changedPositions);
    else this.spelling = this.spelling.filter((i) => this.findNew(i.posId));
    for (const f of this.aiFindings) f.posIds = f.posIds.filter((id) => this.findNew(id));
    this.recheckPlausibility();
    if (note) this.log.push({ time: new Date().toISOString(), note });
    await this.persist();
  }

  async updatePosition(id, fields) {
    const pos = this.findNew(id);
    if (!pos) throw new Error('Position nicht gefunden.');
    const allowed = ['oz', 'kurztext', 'langtext', 'menge', 'einheit'];
    const updated = makePosition({ ...pos, ...Object.fromEntries(Object.entries(fields).filter(([k]) => allowed.includes(k))) });
    Object.assign(pos, { ...updated, id: pos.id, ref: pos.ref, path: pos.path });
    await this.afterChange([pos], `Pos. ${pos.oz} bearbeitet`);
    return plain(pos);
  }

  async deletePosition(id) {
    const idx = this.newLv.positions.findIndex((p) => p.id === id);
    if (idx < 0) throw new Error('Position nicht gefunden.');
    const [pos] = this.newLv.positions.splice(idx, 1);
    this.autoFixes = this.autoFixes.filter((f) => f.posId !== id);
    await this.afterChange(null, `Pos. ${pos.oz} gelöscht`);
  }

  /** Text/Menge/Einheit der Standardposition in die neue Position übernehmen. */
  async applyStandard(newId, stdId, fields = ['kurztext', 'langtext', 'menge', 'einheit']) {
    const pos = this.findNew(newId);
    const std = this.findStd(stdId);
    if (!pos || !std) throw new Error('Position nicht gefunden.');
    for (const f of fields) pos[f] = std[f];
    await this.afterChange([pos], `Pos. ${pos.oz}: Standard übernommen (${fields.join(', ')})`);
  }

  /** Fehlende Standardposition ins neue LV einfügen. */
  async adoptStandard(stdId) {
    const std = this.findStd(stdId);
    if (!std) throw new Error('Standardposition nicht gefunden.');
    const pos = makePosition({ ...std, id: undefined, ref: undefined });
    const key = normalizeOz(pos.oz);
    let idx = this.newLv.positions.findIndex(
      (p) => normalizeOz(p.oz).localeCompare(key, 'de', { numeric: true }) > 0
    );
    if (idx < 0) idx = this.newLv.positions.length;
    this.newLv.positions.splice(idx, 0, pos);
    await this.afterChange([pos], `Pos. ${pos.oz} aus Standard übernommen`);
    return plain(pos);
  }

  // ----------------------------------------------------------- Rechtschreibung

  async applySpelling(issueId, replacement) {
    const issue = this.spelling.find((i) => i.id === issueId);
    if (!issue) throw new Error('Fundstelle nicht mehr aktuell.');
    const pos = this.findNew(issue.posId);
    const text = pos[issue.field];
    if (text.slice(issue.start, issue.end) !== issue.word) throw new Error('Text wurde inzwischen geändert.');
    pos[issue.field] = applyReplacements(text, [{ start: issue.start, end: issue.end, replacement }]);
    await this.afterChange([pos], `Pos. ${pos.oz}: „${issue.word}“ → „${replacement}“`);
  }

  async ignoreWord(word) {
    this.ignored.add(word);
    this.spelling = this.spelling.filter((i) => i.word !== word);
  }

  async undoAutoFix(fixId) {
    const fix = this.autoFixes.find((f) => f.id === fixId);
    if (!fix || fix.undone) return;
    const pos = this.findNew(fix.posId);
    if (pos) {
      const idx = pos[fix.field].indexOf(fix.to);
      if (idx >= 0) {
        pos[fix.field] = pos[fix.field].slice(0, idx) + fix.from + pos[fix.field].slice(idx + fix.to.length);
      }
    }
    fix.undone = true;
    this.ignored.add(fix.from);
    await this.afterChange(pos ? [pos] : null, `Pos. ${fix.oz}: Autokorrektur „${fix.to}“ rückgängig`);
  }

  // ----------------------------------------------------------- Speichern

  async persist() {
    if (!this.workingPath || !this.newLv) return;
    const { lv, failed } = await saveLv(this.newLv, this.workingPath);
    // IDs der Positionen bleiben erhalten, Referenzen werden aktualisiert
    const byId = new Map(this.newLv.positions.map((p) => [p.id, p]));
    for (const p of lv.positions) {
      const mine = byId.get(p.id);
      if (mine) mine.ref = p.ref;
    }
    if (lv.positions.length !== this.newLv.positions.length) {
      // Fallback: neu geladenes Dokument übernehmen
      this.newLv = lv;
      this.recompare();
    } else {
      this.newLv.handle = lv.handle;
      this.newLv.format = lv.format;
      this.newLv.formatLabel = lv.formatLabel;
      this.newLv.writable = lv.writable;
    }
    this.newLv.filePath = this.workingPath;
    this.newLv.fileName = path.basename(this.workingPath);
    this.lastSaved = new Date().toISOString();
    this.failedInserts = failed;
  }

  async saveAs(target) {
    const { lv } = await saveLv(this.newLv, target);
    return lv.filePath;
  }

  /** Geprüftes LV in einem wählbaren Format exportieren (xlsx, gaeb, onorm, gaeb90). */
  async exportAs(target, format) {
    const { exportLv } = require('./export');
    await fs.writeFile(target, await exportLv(this.newLv, format));
    return target;
  }

  // ----------------------------------------------------------- Zustand

  snapshot() {
    if (!this.newLv) return null;
    return {
      standard: { fileName: this.stdLv.fileName, filePath: this.stdLv.filePath, formatLabel: this.stdLv.formatLabel, count: this.stdLv.positions.length, warnings: this.stdLv.warnings },
      neu: {
        fileName: path.basename(this.newLv.originalPath || this.newLv.filePath),
        originalPath: this.newLv.originalPath,
        workingPath: this.workingPath,
        format: this.newLv.format,
        formatLabel: this.newLv.formatLabel,
        count: this.newLv.positions.length,
        warnings: this.newLv.warnings,
      },
      report: this.reportPath ? { fileName: path.basename(this.reportPath), filePath: this.reportPath, chars: this.reportText.length } : null,
      rows: this.rows.map((r) => ({ ...r, std: plain(r.std), neu: plain(r.neu) })),
      summary: summarize(this.rows),
      spelling: this.spelling,
      autoFixes: this.autoFixes,
      plausibility: { ...this.plausibility, aiFindings: this.aiFindings, aiRun: this.aiRun },
      lastSaved: this.lastSaved,
      failedInserts: this.failedInserts || [],
      log: this.log.slice(-50),
    };
  }
}

module.exports = { ReviewSession };

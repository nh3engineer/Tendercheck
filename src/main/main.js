'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const { ReviewSession } = require('../core/session');
const { buildReportHtml } = require('../core/report');
const { scanProject } = require('./scan');
const cfg = require('./config');
const { PROVIDERS } = require('../core/ai');

const ROOT = path.join(__dirname, '..', '..');
let win = null;
let company = {};
let settings = {};
let projectFolder = null;

// ------------------------------------------------------------ Rechtschreibung

let worker = null;
let workerReady = null;
let msgId = 0;
const pending = new Map();

function startWorker() {
  worker = new Worker(path.join(__dirname, 'spell-worker.js'));
  worker.on('message', (msg) => {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error));
  });
  worker.on('error', (err) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  });
  const files = [];
  if (company.firmenWoerterbuch) files.push(company.firmenWoerterbuch);
  workerReady = callWorker({ type: 'init', files, words: settings.woerterbuch || [] });
}

function callWorker(msg) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}

async function checkSpelling(positions) {
  await workerReady;
  return callWorker({ type: 'check', positions });
}

const session = new ReviewSession({ checkSpelling });

// ------------------------------------------------------------ Fenster

function themeCss() {
  let css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'theme.css'), 'utf8');
  if (company.farben && typeof company.farben === 'object') {
    const vars = Object.entries(company.farben)
      .filter(([k, v]) => /^[a-z0-9-]+$/i.test(k) && /^[#a-z0-9(),.\s%]+$/i.test(String(v)))
      .map(([k, v]) => `  --${k}: ${v};`)
      .join('\n');
    css += `\n:root {\n${vars}\n}\n`;
  }
  return css;
}

function logoDataUrl() {
  const candidates = [company.logo, path.join(ROOT, 'assets', 'logo.svg'), path.join(ROOT, 'assets', 'logo.png')].filter(Boolean);
  for (const file of candidates) {
    try {
      const data = fs.readFileSync(file);
      const mime = file.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : file.toLowerCase().endsWith('.jpg') ? 'image/jpeg' : 'image/png';
      return `data:${mime};base64,${data.toString('base64')}`;
    } catch {
      /* nächster Kandidat */
    }
  }
  return null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'Tendercheck',
    icon: path.join(ROOT, 'build', 'icon.png'),
    backgroundColor: '#faf7f6',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ------------------------------------------------------------ IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      console.error(channel, err);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

function rememberProject(folder) {
  settings.letzteProjekte = [folder, ...(settings.letzteProjekte || []).filter((f) => f !== folder)].slice(0, 10);
  cfg.saveSettings(settings);
}

function registerIpc() {
  handle('app:init', () => ({
    version: app.getVersion(),
    settings,
    company: { firmenname: company.firmenname || '', standardOrdner: company.standardOrdner || '', source: company._source },
    themeCss: themeCss(),
    logo: logoDataUrl(),
  }));

  handle('settings:save', (patch) => {
    settings = { ...settings, ...patch };
    cfg.saveSettings(settings);
    return settings;
  });

  handle('dialog:folder', async (title) => {
    const r = await dialog.showOpenDialog(win, { title: title || 'Ordner wählen', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  handle('dialog:file', async (kind, defaultPath) => {
    const filters =
      kind === 'report'
        ? [{ name: 'Technischer Bericht', extensions: ['pdf', 'docx', 'txt'] }]
        : [
            { name: 'Leistungsverzeichnis', extensions: ['x81', 'x82', 'x83', 'x84', 'x85', 'x86', 'xml', 'd81', 'd82', 'd83', 'd84', 'd85', 'd86', 'onlv', 'xlsx', 'xlsm', 'xls', 'csv', 'pdf', 'docx', 'txt'] },
            { name: 'Alle Dateien', extensions: ['*'] },
          ];
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters, defaultPath: defaultPath || projectFolder || undefined });
    return r.canceled ? null : r.filePaths[0];
  });

  handle('project:scan', (folder) => {
    projectFolder = folder;
    rememberProject(folder);
    const scan = scanProject(folder, settings.standardOrdner || company.standardOrdner);
    const saved = cfg.loadProject(folder);
    const exists = (p) => p && fs.existsSync(p);
    return {
      ...scan,
      selection: {
        standard: exists(saved.standard) ? saved.standard : scan.suggestion.standard,
        neu: exists(saved.neu) ? saved.neu : scan.suggestion.neu,
        report: exists(saved.report) ? saved.report : scan.suggestion.report,
      },
      name: saved.name || path.basename(folder),
    };
  });

  handle('analysis:run', async (opts) => {
    if (!opts.standard || !opts.neu) throw new Error('Bitte Standard-LV und neues LV auswählen.');
    if (path.resolve(opts.standard) === path.resolve(opts.neu)) throw new Error('Standard-LV und neues LV sind dieselbe Datei.');
    const project = projectFolder ? cfg.loadProject(projectFolder) : {};
    const res = await session.start({
      standardPath: opts.standard,
      newPath: opts.neu,
      reportPath: opts.report || null,
      autoCorrect: opts.autoCorrect ?? settings.autoKorrektur,
      fromOriginal: !!opts.fromOriginal,
      ignoredWords: project.ignoriert || [],
    });
    if (projectFolder) {
      cfg.saveProject(projectFolder, { ...project, name: opts.name || project.name, standard: opts.standard, neu: opts.neu, report: opts.report || null });
    }
    if (project.kiPruefung && opts.report) await session.runAi(aiConfig(true));
    return { ...session.snapshot(), resumed: res.resumed };
  });

  const mutate = (fn) => async (...args) => {
    await fn(...args);
    return session.snapshot();
  };
  handle('pos:update', mutate((id, fields) => session.updatePosition(id, fields)));
  handle('pos:delete', mutate((id) => session.deletePosition(id)));
  handle('pos:applyStandard', mutate((newId, stdId, fields) => session.applyStandard(newId, stdId, fields)));
  handle('pos:adopt', mutate((stdId) => session.adoptStandard(stdId)));
  handle('spell:apply', mutate((issueId, replacement) => session.applySpelling(issueId, replacement)));
  handle('spell:undoAuto', mutate((fixId) => session.undoAutoFix(fixId)));
  handle(
    'spell:ignore',
    mutate(async (word) => {
      await session.ignoreWord(word);
      if (projectFolder) {
        const p = cfg.loadProject(projectFolder);
        p.ignoriert = [...new Set([...(p.ignoriert || []), word])];
        cfg.saveProject(projectFolder, p);
      }
    })
  );
  handle(
    'spell:learn',
    mutate(async (word) => {
      settings.woerterbuch = [...new Set([...(settings.woerterbuch || []), word])];
      cfg.saveSettings(settings);
      await callWorker({ type: 'add', words: [word] });
      await session.ignoreWord(word);
    })
  );

  handle('lv:saveAs', async () => {
    const snap = session.snapshot();
    if (!snap) throw new Error('Keine Prüfung aktiv.');
    const { FORMATS, formatFromPath } = require('../core/export');
    // Excel zuerst, dann das Ausgangsformat, dann die übrigen
    const order = ['xlsx', snap.neu.format, 'gaeb', 'onorm', 'gaeb90'].filter((f, i, a) => FORMATS[f] && a.indexOf(f) === i);
    const filters = order.map((f) => ({
      ...FORMATS[f].filter,
      name: FORMATS[f].filter.name + (f === snap.neu.format ? ' – Originalformat, alle Inhalte bleiben' : ''),
    }));
    const dir = path.dirname(snap.neu.workingPath);
    const base = path.basename(snap.neu.workingPath, path.extname(snap.neu.workingPath));
    const r = await dialog.showSaveDialog(win, {
      title: 'Geprüftes LV exportieren als …',
      defaultPath: path.join(dir, `${base}.xlsx`),
      filters,
    });
    if (r.canceled || !r.filePath) return null;
    const format = formatFromPath(r.filePath);
    if (!format) throw new Error('Bitte im Feld „Dateityp“ ein Format wählen (Excel, GAEB DA XML, ÖNORM A 2063 oder GAEB 90).');
    return session.exportAs(r.filePath, format);
  });

  handle('report:pdf', async (opts = {}) => {
    const snap = session.snapshot();
    if (!snap) throw new Error('Keine Prüfung aktiv.');
    const base = path.basename(snap.neu.fileName, path.extname(snap.neu.fileName));
    const r = await dialog.showSaveDialog(win, {
      title: 'Prüfbericht als PDF speichern',
      defaultPath: path.join(path.dirname(snap.neu.workingPath), `${base}_Prüfbericht.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled) return null;
    await exportPdf(snap, r.filePath, opts);
    if (opts.open !== false) shell.openPath(r.filePath);
    return r.filePath;
  });

  // ---------------------------------------------------------- KI-Prüfung
  handle('ai:getConfig', () => {
    const c = aiConfig(false);
    return {
      provider: c.provider,
      model: c.model,
      baseUrl: c.baseUrl,
      hasKey: !!c.apiKey,
      keySource: c.keySource,
      companyDefaults: !!company.ki,
      providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { label: v.label, defaultModel: v.defaultModel, needsKey: v.needsKey }])),
      projectEnabled: projectFolder ? !!cfg.loadProject(projectFolder).kiPruefung : false,
      encryption: safeStorage.isEncryptionAvailable(),
    };
  });
  handle('ai:saveConfig', (patch) => {
    settings.ki = { ...(settings.ki || {}) };
    if (patch.provider) settings.ki.anbieter = patch.provider;
    if (patch.model !== undefined) settings.ki.modell = patch.model;
    if (patch.baseUrl !== undefined) settings.ki.ollamaUrl = patch.baseUrl;
    if (patch.apiKey !== undefined) {
      const provider = patch.provider || settings.ki.anbieter || 'mistral';
      settings.kiSchluessel = { ...(settings.kiSchluessel || {}) };
      if (!patch.apiKey) delete settings.kiSchluessel[provider];
      else if (safeStorage.isEncryptionAvailable()) settings.kiSchluessel[provider] = 'enc:' + safeStorage.encryptString(patch.apiKey).toString('base64');
      else throw new Error('Sichere Ablage des Schlüssels ist auf diesem Rechner nicht verfügbar.');
    }
    cfg.saveSettings(settings);
    return true;
  });
  handle('ai:setProject', (enabled) => {
    if (!projectFolder) throw new Error('Kein Projekt geöffnet.');
    cfg.saveProject(projectFolder, { ...cfg.loadProject(projectFolder), kiPruefung: !!enabled });
    return !!enabled;
  });
  handle('ai:run', async () => {
    if (!session.snapshot()) throw new Error('Keine Prüfung aktiv.');
    const run = await session.runAi(aiConfig(true));
    if (run.error) throw new Error(run.error);
    return session.snapshot();
  });

  handle('shell:open', (p) => shell.openPath(p));
  handle('shell:show', (p) => shell.showItemInFolder(p));
}

/** KI-Einstellungen: Benutzer vor Firmenvorgabe; Schlüssel verschlüsselt (Windows DPAPI). */
function aiConfig(withSecret) {
  const firm = company.ki || {};
  const mine = settings.ki || {};
  const provider = mine.anbieter || firm.anbieter || 'mistral';
  let apiKey = '';
  let keySource = null;
  const stored = (settings.kiSchluessel || {})[provider];
  if (stored && stored.startsWith('enc:')) {
    try {
      apiKey = safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
      keySource = 'benutzer';
    } catch {
      apiKey = '';
    }
  }
  if (!apiKey && firm.apiKey && (firm.anbieter || 'mistral') === provider) {
    apiKey = firm.apiKey;
    keySource = 'firma';
  }
  if (!apiKey && provider === 'mistral' && process.env.MISTRAL_API_KEY) {
    apiKey = process.env.MISTRAL_API_KEY;
    keySource = 'umgebung';
  }
  if (!apiKey && provider === 'claude' && process.env.ANTHROPIC_API_KEY) {
    apiKey = process.env.ANTHROPIC_API_KEY;
    keySource = 'umgebung';
  }
  return {
    provider,
    model: mine.modell || (provider === (firm.anbieter || 'mistral') ? firm.modell : '') || '',
    baseUrl: mine.ollamaUrl || firm.ollamaUrl || '',
    apiKey: withSecret ? apiKey : apiKey ? '***' : '',
    keySource,
  };
}

async function exportPdf(snap, target, opts) {
  const html = buildReportHtml(snap, {
    themeCss: themeCss(),
    logoDataUrl: logoDataUrl(),
    companyName: company.firmenname || '',
    projectName: opts.projectName || (projectFolder ? path.basename(projectFolder) : ''),
    includeUnchanged: !!opts.includeUnchanged,
  });
  const tmp = path.join(app.getPath('temp'), `tendercheck-bericht-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await pdfWin.loadFile(tmp);
    const pdf = await pdfWin.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate:
        '<div style="font-size:7pt;color:#888;width:100%;padding:0 14mm;display:flex;justify-content:space-between;"><span>Tendercheck – LV-Prüfbericht</span><span>Seite <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
      margins: { top: 0.6, bottom: 0.7, left: 0.55, right: 0.55 },
    });
    fs.writeFileSync(target, pdf);
  } finally {
    pdfWin.destroy();
    fs.rm(tmp, () => {});
  }
}

// ------------------------------------------------------------ Start

app.whenReady().then(() => {
  company = cfg.loadCompanyConfig();
  settings = cfg.loadSettings();
  if (!settings.standardOrdner && company.standardOrdner) settings.standardOrdner = company.standardOrdner;
  startWorker();
  registerIpc();
  Menu.setApplicationMenu(null);
  createWindow();

  // Automatischer Test-Export (für CI / Screenshots): TENDERCHECK_SELFTEST=<Ordner>
  if (process.env.TENDERCHECK_SELFTEST) selftest(process.env.TENDERCHECK_SELFTEST);
});

/**
 * Selbsttest – läuft auch in der gepackten EXE (CI startet dist/win-unpacked/Tendercheck.exe).
 * Lädt jede Laufzeit-Abhängigkeit, prüft das Beispielprojekt komplett, schreibt
 * und liest eine Excel-Datei (exceljs), erzeugt das PDF und liest es mit pdf.js zurück.
 */
async function selftest(dir) {
  const step = (name) => console.log('SELFTEST', name);
  try {
    step(`gepackt=${app.isPackaged} resources=${process.resourcesPath}`);
    const pkg = require('../../package.json');
    for (const dep of Object.keys(pkg.dependencies || {})) {
      try {
        require(dep);
      } catch (err) {
        // reine ESM-Pakete (dictionary-*, pdfjs-dist) werden anders geladen – sie müssen aber vorhanden sein
        const esm = ['ERR_REQUIRE_ESM', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_REQUIRE_ASYNC_MODULE'].includes(err.code);
        const pkgJson = path.join(__dirname, '..', '..', 'node_modules', dep, 'package.json');
        if (!esm || !fs.existsSync(pkgJson)) throw new Error(`Modul ${dep} fehlt: ${err.message}`);
      }
      step(`modul ${dep} ok`);
    }

    const scan = scanProject(dir, null);
    await session.start({
      standardPath: scan.suggestion.standard,
      newPath: scan.suggestion.neu,
      reportPath: scan.suggestion.report,
      autoCorrect: true,
      fromOriginal: true,
    });
    const snap = session.snapshot();
    if (!snap.rows || !snap.rows.length) throw new Error('Vergleich lieferte keine Positionen');
    step(`vergleich ok (${snap.rows.length} Zeilen)`);

    const { positionsToXlsx } = require('../core/parsers/excel');
    const { loadLv } = require('../core/parsers');
    const os = require('os');
    const xlsxPath = path.join(os.tmpdir(), `tendercheck-selftest-${process.pid}.xlsx`);
    fs.writeFileSync(xlsxPath, await positionsToXlsx(session.newLv.positions, 'Selbsttest'));
    const back = await loadLv(xlsxPath);
    fs.rmSync(xlsxPath, { force: true });
    if (back.positions.length !== session.newLv.positions.length) throw new Error('Excel-Rundlauf fehlerhaft');
    step('excel ok');

    const { exportLv, FORMATS } = require('../core/export');
    for (const f of Object.keys(FORMATS)) {
      const target = path.join(os.tmpdir(), `tendercheck-selftest-${process.pid}.${FORMATS[f].ext}`);
      fs.writeFileSync(target, await exportLv(session.newLv, f));
      const n = (await loadLv(target)).positions.length;
      fs.rmSync(target, { force: true });
      if (n !== session.newLv.positions.length) throw new Error(`Export ${f} fehlerhaft`);
      step(`export ${f} ok`);
    }

    const out = process.env.TENDERCHECK_SELFTEST_OUT || path.join(dir, 'selftest.pdf');
    await exportPdf(session.snapshot(), out, { projectName: 'Selbsttest' });
    const { pdfToText } = require('../core/parsers/text');
    const text = await pdfToText(fs.readFileSync(out));
    if (!/Selbsttest|Prüfbericht/i.test(text)) throw new Error('PDF nicht lesbar');
    step('pdf ok');

    console.log('SELFTEST OK', out);
    app.exit(0);
  } catch (err) {
    console.error('SELFTEST FAILED', err);
    app.exit(1);
  }
}

app.on('window-all-closed', () => {
  if (worker) worker.terminate();
  app.quit();
});

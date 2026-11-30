'use strict';

/**
 * Einstellungen.
 *
 * 1. Firmen-Konfiguration (nur lesen, vom Admin verteilt). Gesucht in:
 *    - Umgebungsvariable TENDERCHECK_CONFIG (Pfad zur Datei)
 *    - config.json neben der Tendercheck.exe
 *    - %PROGRAMDATA%\Tendercheck\config.json
 * 2. Benutzer-Einstellungen in %APPDATA%\Tendercheck\einstellungen.json
 * 3. Projekt-Einstellungen in <Projektordner>\.tendercheck\projekt.json
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function companyConfigCandidates() {
  const list = [];
  if (process.env.TENDERCHECK_CONFIG) list.push(process.env.TENDERCHECK_CONFIG);
  list.push(path.join(path.dirname(process.execPath), 'config.json'));
  if (process.env.PROGRAMDATA) list.push(path.join(process.env.PROGRAMDATA, 'Tendercheck', 'config.json'));
  if (!app.isPackaged) list.push(path.join(__dirname, '..', '..', 'config.json'));
  return list;
}

function loadCompanyConfig() {
  for (const file of companyConfigCandidates()) {
    const data = readJson(file);
    if (data) return { ...data, _source: file };
  }
  return { _source: null };
}

const DEFAULT_SETTINGS = {
  standardOrdner: '',
  autoKorrektur: true,
  letzteProjekte: [],
  woerterbuch: [],
};

function settingsFile() {
  return path.join(app.getPath('userData'), 'einstellungen.json');
}

function loadSettings() {
  return { ...DEFAULT_SETTINGS, ...(readJson(settingsFile()) || {}) };
}

function saveSettings(settings) {
  writeJson(settingsFile(), settings);
}

function projectFile(folder) {
  return path.join(folder, '.tendercheck', 'projekt.json');
}

function loadProject(folder) {
  return readJson(projectFile(folder)) || {};
}

function saveProject(folder, data) {
  try {
    writeJson(projectFile(folder), data);
  } catch {
    /* Ordner evtl. schreibgeschützt */
  }
}

module.exports = { loadCompanyConfig, loadSettings, saveSettings, loadProject, saveProject, readJson };

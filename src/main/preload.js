'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => async (...args) => {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
};

contextBridge.exposeInMainWorld('api', {
  init: call('app:init'),
  saveSettings: call('settings:save'),
  pickFolder: call('dialog:folder'),
  pickFile: call('dialog:file'),
  scanProject: call('project:scan'),
  runAnalysis: call('analysis:run'),
  updatePosition: call('pos:update'),
  deletePosition: call('pos:delete'),
  applyStandard: call('pos:applyStandard'),
  adoptStandard: call('pos:adopt'),
  applySpelling: call('spell:apply'),
  undoAutoFix: call('spell:undoAuto'),
  ignoreWord: call('spell:ignore'),
  learnWord: call('spell:learn'),
  saveAs: call('lv:saveAs'),
  aiGetConfig: call('ai:getConfig'),
  aiSaveConfig: call('ai:saveConfig'),
  aiSetProject: call('ai:setProject'),
  aiRun: call('ai:run'),
  exportPdf: call('report:pdf'),
  openPath: call('shell:open'),
  showInFolder: call('shell:show'),
});

'use strict';

/** Rechtschreibprüfung im Hintergrund-Thread, damit die Oberfläche flüssig bleibt. */

const { parentPort } = require('worker_threads');
const { SpellChecker, checkPositions } = require('../core/spell');

let checker = null;

parentPort.on('message', (msg) => {
  try {
    if (msg.type === 'init') {
      checker = new SpellChecker({ extraWordFiles: msg.files || [], extraWords: msg.words || [] });
      parentPort.postMessage({ id: msg.id, ok: true });
    } else if (msg.type === 'add') {
      for (const w of msg.words) checker.addWord(w);
      parentPort.postMessage({ id: msg.id, ok: true });
    } else if (msg.type === 'check') {
      const issues = checkPositions(checker, msg.positions);
      parentPort.postMessage({ id: msg.id, ok: true, result: issues });
    }
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err.message });
  }
});

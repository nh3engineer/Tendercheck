'use strict';

/**
 * Offline-Rechtschreibprüfung (Deutsch, Deutschland + Österreich).
 *
 * Basis: Hunspell-Wörterbücher (igerman98) über nspell. Weil nspell
 * zusammengesetzte Wörter nur eingeschränkt kennt, zerlegt eine eigene
 * Kompositaerkennung Wörter wie „Kältemittelrohrleitung“ in bekannte Teile.
 * Dazu kommen ein Fachwörterbuch Kältetechnik, ein Firmenwörterbuch und ein
 * persönliches Wörterbuch.
 */

const fs = require('fs');
const path = require('path');
const nspell = require('nspell');

const WORD_RE = /[A-Za-zÄÖÜäöüßÀ-ÿ]+(?:-[A-Za-zÄÖÜäöüßÀ-ÿ]+)*/g;
const FUGEN = ['s', 'es', 'n', 'en', 'er', 'e'];

function dictDir(name) {
  return path.join(__dirname, '..', '..', 'node_modules', name);
}

/** Damerau-Levenshtein-Distanz (eingeschränkt), case-insensitiv. */
function distance(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const d = [];
  for (let i = 0; i <= a.length; i++) {
    d[i] = [i];
  }
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function readWordList(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

class SpellChecker {
  /**
   * @param {object} opts
   * @param {string[]} [opts.extraWordFiles] zusätzliche Wortlisten (eine Zeile = ein Wort)
   * @param {string[]} [opts.extraWords]
   */
  constructor(opts = {}) {
    const de = dictDir('dictionary-de');
    this.spell = nspell(fs.readFileSync(path.join(de, 'index.aff')), fs.readFileSync(path.join(de, 'index.dic')));
    try {
      const at = dictDir('dictionary-de-at');
      this.spell.dictionary(fs.readFileSync(path.join(at, 'index.dic')));
    } catch {
      /* österreichisches Wörterbuch optional */
    }
    this.custom = new Set();
    const glossary = path.join(__dirname, '..', '..', 'assets', 'woerterbuch', 'kaeltetechnik.txt');
    for (const w of readWordList(glossary)) this.addWord(w);
    for (const f of opts.extraWordFiles || []) for (const w of readWordList(f)) this.addWord(w);
    for (const w of opts.extraWords || []) this.addWord(w);
    this.cache = new Map();
    this.suggestCache = new Map();
  }

  addWord(word) {
    const w = String(word || '').trim();
    if (!w) return;
    this.custom.add(w.toLowerCase());
    this.spell.add(w);
    if (this.cache) this.cache.delete(w);
  }

  /** Einfaches Nachschlagen ohne Kompositazerlegung. */
  isSimple(word) {
    if (this.custom.has(word.toLowerCase())) return true;
    if (this.spell.correct(word)) return true;
    // Satzanfang: großgeschriebenes Kleinwort
    if (/^[A-ZÄÖÜ][a-zäöüß]/.test(word) && this.spell.correct(word.toLowerCase())) return true;
    return false;
  }

  /** Kann `part` als Bestimmungswort (vorderer Teil eines Kompositums) dienen? */
  isModifier(part) {
    if (part.length < 3) return false;
    const cap = part[0].toUpperCase() + part.slice(1);
    const low = part.toLowerCase();
    if (this.isSimple(cap) || this.isSimple(low)) return true;
    for (const f of FUGEN) {
      if (low.endsWith(f) && low.length - f.length >= 3) {
        const stem = cap.slice(0, -f.length);
        if (this.isSimple(stem) || this.isSimple(stem.toLowerCase())) return true;
      }
    }
    // Verbstamm: „Absperr“-ventil → absperren
    if (this.isSimple(low + 'en') || this.isSimple(low + 'n')) return true;
    return false;
  }

  isCompound(word, depth = 0) {
    if (depth > 4 || word.length < 6) return false;
    for (let i = word.length - 3; i >= 3; i--) {
      const left = word.slice(0, i);
      const rightRaw = word.slice(i);
      const right = rightRaw[0].toUpperCase() + rightRaw.slice(1);
      const rightOk = this.isSimple(right) || this.isSimple(rightRaw) || this.isCompound(right, depth + 1);
      if (!rightOk) continue;
      if (this.isModifier(left) || this.isCompound(left[0].toUpperCase() + left.slice(1), depth + 1)) return true;
    }
    return false;
  }

  isCorrect(word) {
    if (this.cache.has(word)) return this.cache.get(word);
    let ok = this.isSimple(word);
    if (!ok) ok = this.isCompound(word);
    if (!ok && /^[A-ZÄÖÜ]/.test(word) && word.length >= 6) {
      // Flexionsendungen bei Hauptwörtern: Verdichters, Leitungen, Kältemitteln
      for (const end of ['s', 'es', 'n', 'en', 'e', 'er', 'ern']) {
        if (word.endsWith(end)) {
          const stem = word.slice(0, -end.length);
          if (stem.length >= 4 && (this.isSimple(stem) || this.isCompound(stem))) {
            ok = true;
            break;
          }
        }
      }
    }
    if (!ok && /^[A-ZÄÖÜ]/.test(word) && word.length >= 6) {
      // Adjektive/Verben am Satzanfang als Komposita
      ok = this.isCompound(word.toLowerCase());
    }
    this.cache.set(word, ok);
    return ok;
  }

  suggest(word) {
    if (this.suggestCache.has(word)) return this.suggestCache.get(word);
    let list = word.length <= 30 ? this.spell.suggest(word) : [];
    if (list.length < 3 && word.length >= 8) {
      // Kompositum mit Tippfehler: bekannten Teil festhalten, Rest korrigieren
      for (let i = 3; i <= word.length - 3 && list.length < 6; i++) {
        const left = word.slice(0, i);
        const right = word.slice(i);
        const rightCap = right[0].toUpperCase() + right.slice(1);
        if (this.isModifier(left) && !this.isSimple(rightCap) && right.length >= 4) {
          for (const s of this.spell.suggest(rightCap).slice(0, 3)) {
            const cand = left + s.toLowerCase();
            if (!list.includes(cand)) list.push(cand);
          }
        }
        if ((this.isSimple(rightCap) || this.isCompound(rightCap)) && !this.isModifier(left) && left.length >= 4) {
          for (const s of this.spell.suggest(left[0].toUpperCase() + left.slice(1)).slice(0, 3)) {
            const cand = s + right;
            const fixed = /^[a-zäöü]/.test(word) ? cand.toLowerCase() : cand[0].toUpperCase() + cand.slice(1);
            if (!list.includes(fixed)) list.push(fixed);
          }
        }
      }
    }
    list = list
      .filter((s) => s !== word)
      .sort((a, b) => distance(word, a) - distance(word, b))
      .slice(0, 6);
    this.suggestCache.set(word, list);
    return list;
  }

  /**
   * Text prüfen.
   * @returns {Array<{word, start, end, suggestions, auto}>}
   *  auto = sichere Korrektur (genau ein Vorschlag mit Abstand 1)
   */
  checkText(text) {
    const issues = [];
    if (!text) return issues;
    WORD_RE.lastIndex = 0;
    let m;
    while ((m = WORD_RE.exec(text))) {
      const token = m[0];
      const before = text[m.index - 1] || '';
      const after = text[m.index + token.length] || '';
      if (/[0-9_@/\\]/.test(before) || /[0-9_@/\\]/.test(after)) continue; // R290, DN50, Pfade
      let offset = 0;
      for (const part of token.split('-')) {
        const start = m.index + offset;
        offset += part.length + 1;
        if (part.length < 3) continue;
        if (part === part.toUpperCase()) continue; // Abkürzungen: PVC, MSR
        if (/[a-zäöüß][A-ZÄÖÜ]/.test(part)) continue; // CamelCase / Produktnamen
        const nextChar = text[start + part.length] || '';
        if (nextChar === '.' && part.length <= 5 && !this.isSimple(part)) continue; // inkl., bzw., lt.
        if (this.isCorrect(part)) continue;
        const suggestions = this.suggest(part);
        const best = suggestions[0];
        let auto = false;
        if (best && part.length >= 6) {
          // sichere Korrektur: ein einziger Tipp-/Buchstabendreher, erster Vorschlag
          auto = distance(part, best) === 1 && best.toLowerCase() !== part.toLowerCase();
        }
        issues.push({ word: part, start, end: start + part.length, suggestions, auto });
      }
    }
    return issues;
  }
}

/** Ersetzt Bereiche in einem Text (Bereiche dürfen sich nicht überlappen). */
function applyReplacements(text, replacements) {
  const sorted = [...replacements].sort((a, b) => b.start - a.start);
  let out = text;
  for (const r of sorted) out = out.slice(0, r.start) + r.replacement + out.slice(r.end);
  return out;
}

/**
 * Prüft alle Positionen eines LV.
 * @returns {Array<{id, posId, oz, field, word, start, end, suggestions, auto, context}>}
 */
function checkPositions(checker, positions, onProgress) {
  const out = [];
  positions.forEach((p, i) => {
    for (const field of ['kurztext', 'langtext']) {
      const text = p[field] || '';
      for (const issue of checker.checkText(text)) {
        const cs = Math.max(0, issue.start - 40);
        const ce = Math.min(text.length, issue.end + 40);
        out.push({
          id: `${p.id}:${field}:${issue.start}`,
          posId: p.id,
          oz: p.oz,
          field,
          ...issue,
          context: {
            before: (cs > 0 ? '…' : '') + text.slice(cs, issue.start),
            after: text.slice(issue.end, ce) + (ce < text.length ? '…' : ''),
          },
        });
      }
    }
    if (onProgress && i % 25 === 0) onProgress(i / positions.length);
  });
  return out;
}

module.exports = { SpellChecker, checkPositions, applyReplacements, distance };

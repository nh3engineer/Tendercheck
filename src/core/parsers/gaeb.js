'use strict';

/**
 * GAEB DA XML (X81 bis X86, Versionen 3.x und 2.x).
 *
 * Gelesen wird über ein DOM, damit Änderungen (Texte, Mengen, Einheiten,
 * gelöschte oder übernommene Positionen) wieder in die Originalstruktur
 * zurückgeschrieben werden können, ohne andere Inhalte zu verlieren.
 */

const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { makePosition, normalizeOz } = require('../model');

function children(el, name) {
  const out = [];
  if (!el) return out;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || n.localName === name)) out.push(n);
  }
  return out;
}

function child(el, name) {
  return children(el, name)[0] || null;
}

function descendant(el, name) {
  if (!el) return null;
  const list = el.getElementsByTagNameNS('*', name);
  return list && list.length ? list[0] : null;
}

const BLOCK_TAGS = new Set(['p', 'br', 'div', 'li', 'tr']);

/** Text aus GAEB-Fließtext (p/span/br) mit Absätzen als \n. */
function richText(el) {
  if (!el) return '';
  let out = '';
  const walk = (node) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 || n.nodeType === 4) out += n.nodeValue;
      else if (n.nodeType === 1) {
        if (n.localName === 'br') out += '\n';
        else {
          walk(n);
          if (BLOCK_TAGS.has(n.localName)) out += '\n';
        }
      }
    }
  };
  walk(el);
  return out
    .replace(/[ \t\r]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function detectEncoding(buffer) {
  const head = buffer.slice(0, 200).toString('latin1');
  const m = head.match(/encoding=["']([^"']+)["']/i);
  const enc = m ? m[1].toLowerCase() : 'utf-8';
  if (/8859-1|latin-?1|windows-1252|cp1252/.test(enc)) return 'latin1';
  return 'utf8';
}

function decode(buffer) {
  const enc = detectEncoding(buffer);
  let text = buffer.toString(enc);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { text, encoding: enc };
}

/** Phase (DP) aus dem Dokument oder der Dateiendung ableiten. */
function detectPhase(doc, filePath) {
  const dp = descendant(doc.documentElement, 'DP');
  if (dp && dp.textContent.trim()) return dp.textContent.trim();
  const m = String(filePath || '').match(/\.[xd](8\d)$/i);
  return m ? m[1] : '';
}

function parseGaeb(buffer, filePath) {
  const { text, encoding } = decode(buffer);
  const errors = [];
  const doc = new DOMParser({
    onError: (level, msg) => {
      if (level !== 'warning') errors.push(msg);
    },
  }).parseFromString(text, 'text/xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'GAEB') {
    throw new Error('Keine gültige GAEB-XML-Datei (Wurzelelement <GAEB> fehlt).');
  }
  const boq = descendant(root, 'BoQ');
  if (!boq) throw new Error('Die GAEB-Datei enthält kein Leistungsverzeichnis (<BoQ>).');

  const positions = [];
  const prjName = descendant(root, 'NamePrj');
  const lvName = descendant(child(boq, 'BoQInfo'), 'Name');

  const walkBody = (body, ozParts, path) => {
    for (const el of children(body)) {
      if (el.localName === 'BoQCtgy') {
        const part = el.getAttribute('RNoPart') || '';
        const title = richText(child(el, 'LblTx'));
        walkBody(child(el, 'BoQBody'), [...ozParts, part], [...path, [part, title].filter(Boolean).join(' ')]);
      } else if (el.localName === 'Itemlist') {
        for (const item of children(el, 'Item')) {
          const part = item.getAttribute('RNoPart') || '';
          const index = item.getAttribute('RNoIndex');
          const oz = [...ozParts, part].filter((p) => p !== '').join('.') + (index ? index : '');
          const desc = child(item, 'Description');
          const kurz = richText(descendant(desc, 'TextOutlTxt')) || richText(descendant(desc, 'OutlTxt'));
          const detail = descendant(desc, 'DetailTxt');
          const lang = richText(detail ? descendant(detail, 'Text') || detail : null);
          const qty = child(item, 'Qty');
          const qu = child(item, 'QU');
          positions.push(
            makePosition({
              oz,
              kurztext: kurz,
              langtext: lang,
              menge: qty && qty.textContent.trim() !== '' ? Number(qty.textContent.trim()) : null,
              einheit: qu ? qu.textContent.trim() : '',
              path,
              ref: { item },
            })
          );
        }
      } else if (el.localName === 'BoQBody') {
        walkBody(el, ozParts, path);
      }
    }
  };
  walkBody(child(boq, 'BoQBody'), [], []);

  return {
    format: 'gaeb',
    formatLabel: `GAEB DA XML${detectPhase(doc, filePath) ? ' X' + detectPhase(doc, filePath) : ''}`,
    title: (lvName && lvName.textContent.trim()) || (prjName && prjName.textContent.trim()) || '',
    positions,
    writable: true,
    handle: { doc, encoding, boq },
    warnings: errors.slice(0, 5),
  };
}

// ---------------------------------------------------------------- Schreiben

function ns(doc) {
  return doc.documentElement.namespaceURI || null;
}

function el(doc, name) {
  return doc.createElementNS(ns(doc), name);
}

function ensureChild(doc, parent, name, before) {
  let c = child(parent, name);
  if (!c) {
    c = el(doc, name);
    const ref = before ? child(parent, before) : null;
    if (ref) parent.insertBefore(c, ref);
    else parent.appendChild(c);
  }
  return c;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function fillParagraphs(doc, target, text) {
  clear(target);
  const lines = String(text || '').split('\n');
  for (const line of lines) {
    const p = el(doc, 'p');
    const span = el(doc, 'span');
    span.appendChild(doc.createTextNode(line));
    p.appendChild(span);
    target.appendChild(p);
  }
}

function formatQty(n) {
  if (n == null || n === '') return null;
  return Number(n).toFixed(3);
}

function writeItem(doc, item, pos) {
  const qty = child(item, 'Qty');
  const q = formatQty(pos.menge);
  if (q != null) {
    const qtyEl = qty || ensureChild(doc, item, 'Qty', 'QU') ;
    clear(qtyEl);
    qtyEl.appendChild(doc.createTextNode(q));
  }
  if (pos.einheit) {
    const qu = ensureChild(doc, item, 'QU', 'Description');
    clear(qu);
    qu.appendChild(doc.createTextNode(pos.einheit));
  }
  const desc = ensureChild(doc, item, 'Description');
  const complete = ensureChild(doc, desc, 'CompleteText');
  const detail = ensureChild(doc, complete, 'DetailTxt');
  const text = ensureChild(doc, detail, 'Text');
  fillParagraphs(doc, text, pos.langtext);
  const outline = ensureChild(doc, complete, 'OutlineText');
  const outl = ensureChild(doc, outline, 'OutlTxt');
  const tot = ensureChild(doc, outl, 'TextOutlTxt');
  fillParagraphs(doc, tot, pos.kurztext);
}

/** Kategorie mit passender OZ im Ziel-Dokument suchen, sonst null. */
function findItemlistFor(handle, ozParts) {
  let body = child(handle.boq, 'BoQBody');
  for (const part of ozParts) {
    const ctgy = children(body, 'BoQCtgy').find(
      (c) => normalizeOz(c.getAttribute('RNoPart')) === normalizeOz(part)
    );
    if (!ctgy) return null;
    body = child(ctgy, 'BoQBody');
    if (!body) return null;
  }
  return child(body, 'Itemlist');
}

/**
 * Schreibt die Positionen in das geladene Dokument zurück.
 * - vorhandene Positionen (ref.item) werden aktualisiert
 * - Positionen, die nicht mehr in `positions` stehen, werden entfernt
 * - neue Positionen (ohne ref) werden in die passende Kategorie eingefügt
 */
function serializeGaeb(lv) {
  const { doc, encoding } = lv.handle;
  const keep = new Set();
  const failed = [];
  for (const pos of lv.positions) {
    if (pos.ref && pos.ref.item && pos.ref.item.ownerDocument === doc) {
      keep.add(pos.ref.item);
      writeItem(doc, pos.ref.item, pos);
    }
  }
  // gelöschte Positionen entfernen
  const all = doc.getElementsByTagNameNS('*', 'Item');
  const toRemove = [];
  for (let i = 0; i < all.length; i++) if (!keep.has(all[i])) toRemove.push(all[i]);
  for (const item of toRemove) item.parentNode.removeChild(item);

  // neue Positionen einfügen
  for (const pos of lv.positions) {
    if (pos.ref && pos.ref.item && pos.ref.item.ownerDocument === doc) continue;
    const parts = String(pos.oz).split('.').filter(Boolean);
    const itemPart = parts.pop();
    const list = findItemlistFor(lv.handle, parts);
    if (!list) {
      failed.push(pos.oz);
      continue;
    }
    const item = el(doc, 'Item');
    item.setAttribute('RNoPart', itemPart || '');
    item.setAttribute('ID', `TC${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`);
    writeItem(doc, item, pos);
    const next = children(list, 'Item').find(
      (it) => normalizeOz(it.getAttribute('RNoPart')).localeCompare(normalizeOz(itemPart), 'de', { numeric: true }) > 0
    );
    if (next) list.insertBefore(item, next);
    else list.appendChild(item);
    pos.ref = { item };
  }

  let xml = new XMLSerializer().serializeToString(doc);
  if (!/^<\?xml/.test(xml)) {
    xml = `<?xml version="1.0" encoding="${encoding === 'latin1' ? 'ISO-8859-1' : 'UTF-8'}"?>\n` + xml;
  }
  return { buffer: Buffer.from(xml, encoding), failed };
}

module.exports = { parseGaeb, serializeGaeb, richText };

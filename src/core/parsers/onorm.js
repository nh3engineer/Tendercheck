'use strict';

/**
 * ÖNORM A 2063 (ONLV-XML, Datenträgeraustausch Österreich).
 *
 * Gliederung: LG (Leistungsgruppe) → ULG (Unterleistungsgruppe) →
 * Grundtextnummer mit Folgepositionen (A, B, …) oder ungeteilte Position.
 * OZ wird als "LG.ULG.NrFt" gebildet, z. B. "01.02.03A".
 *
 * Langtext einer Folgeposition = Grundtext + Folgetext. Beim Speichern wird
 * nur der Folgetext geschrieben, solange der Grundtext unverändert ist.
 *
 * Gelesen wird namespace-unabhängig über die Elementnamen; dadurch werden
 * die Schema-Versionen 2009 bis 2021 abgedeckt.
 */

const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { makePosition, normalizeOz } = require('../model');
const { richText } = require('./gaeb');

function children(el, name) {
  const out = [];
  if (!el) return out;
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && (!name || n.localName === name)) out.push(n);
  }
  return out;
}
const child = (el, name) => children(el, name)[0] || null;

function find(el, name) {
  if (!el) return null;
  const list = el.getElementsByTagNameNS('*', name);
  return list && list.length ? list[0] : null;
}

function findAll(el, name) {
  const list = el.getElementsByTagNameNS('*', name);
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(list[i]);
  return out;
}

function nr(el) {
  return el.getAttribute('nr') || el.getAttribute('ftnr') || '';
}

function heading(el, propsName) {
  const props = child(el, propsName);
  return richText(find(props || el, 'ueberschrift'));
}

function isOnorm(text) {
  return /<\s*(\w+:)?onlv[\s>]/i.test(text.slice(0, 2000));
}

/** Eigenschaften einer Position (stichwort, langtext, einheit, lv-menge). */
function readProps(posEl) {
  const props = child(posEl, 'pos-eigenschaften') || posEl;
  const mengeEl = child(props, 'lv-menge') || child(props, 'menge');
  const mengeTxt = mengeEl ? mengeEl.textContent.trim().replace(',', '.') : '';
  return {
    props,
    kurz: richText(child(props, 'stichwort') || child(props, 'kurztext')),
    lang: richText(child(props, 'langtext')),
    einheit: (child(props, 'einheit') || { textContent: '' }).textContent.trim(),
    menge: mengeTxt !== '' && Number.isFinite(Number(mengeTxt)) ? Number(mengeTxt) : null,
  };
}

function parseOnorm(buffer, filePath) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const doc = new DOMParser({ onError: () => {} }).parseFromString(text, 'text/xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'onlv') throw new Error('Keine gültige ÖNORM-A2063-Datei (Wurzelelement <onlv> fehlt).');
  const lvRoot = find(root, 'ausschreibungs-lv') || find(root, 'angebots-lv') || root;
  const positions = [];

  for (const lg of findAll(lvRoot, 'lg')) {
    const lgNr = nr(lg);
    const lgTitle = heading(lg, 'lg-eigenschaften');
    for (const ulg of findAll(lg, 'ulg')) {
      const ulgNr = nr(ulg);
      const ulgTitle = heading(ulg, 'ulg-eigenschaften');
      const path = [`${lgNr} ${lgTitle}`.trim(), `${lgNr}.${ulgNr} ${ulgTitle}`.trim()];
      const posList = find(ulg, 'positionen') || ulg;
      for (const el of children(posList)) {
        if (el.localName === 'grundtextnr') {
          const gtNr = nr(el);
          const gt = child(el, 'grundtext');
          const grundtext = richText(gt ? child(gt, 'langtext') || gt : null);
          const gtKurz = gt ? richText(child(gt, 'stichwort') || child(gt, 'kurztext')) : '';
          for (const fp of children(el, 'folgeposition')) {
            const r = readProps(fp);
            positions.push(
              makePosition({
                oz: `${lgNr}.${ulgNr}.${gtNr}${nr(fp)}`,
                kurztext: r.kurz || gtKurz,
                langtext: [grundtext, r.lang].filter(Boolean).join('\n'),
                menge: r.menge,
                einheit: r.einheit,
                path,
                ref: { item: fp, grundtext },
              })
            );
          }
        } else if (el.localName === 'ungeteilteposition') {
          const r = readProps(el);
          positions.push(
            makePosition({
              oz: `${lgNr}.${ulgNr}.${nr(el)}`,
              kurztext: r.kurz,
              langtext: r.lang,
              menge: r.menge,
              einheit: r.einheit,
              path,
              ref: { item: el, grundtext: '' },
            })
          );
        }
      }
    }
  }
  const name = find(lvRoot, 'lvbezeichnung') || find(root, 'vorhaben');
  return {
    format: 'onorm',
    formatLabel: 'ÖNORM A 2063 (ONLV)',
    title: name ? name.textContent.trim() : '',
    positions,
    writable: true,
    handle: { doc, lvRoot },
    warnings: [],
  };
}

// ---------------------------------------------------------------- Schreiben

function setText(doc, parent, name, value, asParagraphs) {
  let el = child(parent, name);
  if (!el) {
    el = doc.createElementNS(parent.namespaceURI, name);
    parent.appendChild(el);
  }
  while (el.firstChild) el.removeChild(el.firstChild);
  if (asParagraphs) {
    for (const line of String(value || '').split('\n')) {
      const p = doc.createElementNS(parent.namespaceURI, 'p');
      p.appendChild(doc.createTextNode(line));
      el.appendChild(p);
    }
  } else {
    el.appendChild(doc.createTextNode(String(value ?? '')));
  }
}

function writePos(doc, item, pos, grundtext) {
  const props = child(item, 'pos-eigenschaften') || item;
  setText(doc, props, 'stichwort', pos.kurztext);
  let folgetext = pos.langtext || '';
  if (grundtext && folgetext.startsWith(grundtext)) folgetext = folgetext.slice(grundtext.length).replace(/^\n/, '');
  setText(doc, props, 'langtext', folgetext, true);
  if (pos.einheit) setText(doc, props, 'einheit', pos.einheit);
  if (pos.menge != null) setText(doc, props, child(props, 'menge') && !child(props, 'lv-menge') ? 'menge' : 'lv-menge', Number(pos.menge).toFixed(3));
}

function serializeOnorm(lv) {
  const { doc, lvRoot } = lv.handle;
  const keep = new Set();
  const failed = [];
  for (const pos of lv.positions) {
    if (pos.ref && pos.ref.item && pos.ref.item.ownerDocument === doc) {
      keep.add(pos.ref.item);
      writePos(doc, pos.ref.item, pos, pos.ref.grundtext);
    }
  }
  for (const el of [...findAll(lvRoot, 'folgeposition'), ...findAll(lvRoot, 'ungeteilteposition')]) {
    if (!keep.has(el)) {
      const parent = el.parentNode;
      parent.removeChild(el);
      if (parent.localName === 'grundtextnr' && !children(parent, 'folgeposition').length) parent.parentNode.removeChild(parent);
    }
  }
  // neue Positionen als ungeteilte Position in die passende ULG einfügen
  for (const pos of lv.positions) {
    if (pos.ref && pos.ref.item && pos.ref.item.ownerDocument === doc) continue;
    const [lgNr, ulgNr, rest] = String(pos.oz).split('.');
    const lg = findAll(lvRoot, 'lg').find((e) => normalizeOz(nr(e)) === normalizeOz(lgNr));
    const ulg = lg && findAll(lg, 'ulg').find((e) => normalizeOz(nr(e)) === normalizeOz(ulgNr));
    const list = ulg && (find(ulg, 'positionen') || ulg);
    if (!list || !rest) {
      failed.push(pos.oz);
      continue;
    }
    const ns = list.namespaceURI;
    const el = doc.createElementNS(ns, 'ungeteilteposition');
    el.setAttribute('nr', rest.replace(/[A-Z]$/i, ''));
    const props = doc.createElementNS(ns, 'pos-eigenschaften');
    el.appendChild(props);
    writePos(doc, el, pos, '');
    list.appendChild(el);
    pos.ref = { item: el, grundtext: '' };
  }
  let xml = new XMLSerializer().serializeToString(doc);
  if (!/^<\?xml/.test(xml)) xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
  return { buffer: Buffer.from(xml, 'utf8'), failed };
}

module.exports = { parseOnorm, serializeOnorm, isOnorm };

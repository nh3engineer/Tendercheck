'use strict';

/**
 * Export des geprüften LV in ein frei wählbares Format.
 *
 * Ist Ziel- gleich Ausgangsformat, wird die Originaldatei fortgeschrieben
 * (alle übrigen Inhalte wie Preise, Formatierung, Zusatzdaten bleiben).
 * Sonst wird aus den Positionen eine neue Datei im Zielformat erzeugt:
 * OZ, Gliederung, Kurztext, Langtext, Menge und Einheit.
 */

const { serializeLv } = require('./parsers');
const { positionsToXlsx } = require('./parsers/excel');

const FORMATS = {
  xlsx: { label: 'Excel (.xlsx)', ext: 'xlsx', filter: { name: 'Excel-Arbeitsmappe', extensions: ['xlsx'] } },
  gaeb: { label: 'GAEB DA XML (.x83)', ext: 'x83', filter: { name: 'GAEB DA XML', extensions: ['x83', 'x81', 'x84', 'x86'] } },
  onorm: { label: 'ÖNORM A 2063 (.onlv)', ext: 'onlv', filter: { name: 'ÖNORM A 2063', extensions: ['onlv'] } },
  gaeb90: { label: 'GAEB 90 (.d83)', ext: 'd83', filter: { name: 'GAEB 90', extensions: ['d83'] } },
};

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const ozParts = (oz) => String(oz || '').split('.').map((s) => s.trim()).filter(Boolean);

/** Überschrift ohne vorangestellte Nummer ("01 Kälte" → "Kälte"). */
function headingText(entry, num) {
  if (!entry) return '';
  const s = String(entry).trim();
  const m = s.match(/^(\S+)\s+(.*)$/);
  if (m && (m[1] === num || /^[\d.]+$/.test(m[1]))) return m[2];
  return /^[\d.]+$/.test(s) ? '' : s;
}

/**
 * Baum aus OZ-Ebenen: Bereiche (alle Teile außer dem letzten) und Positionen.
 * Titel der Bereiche kommen aus p.path.
 */
function buildTree(positions) {
  const root = { nr: '', title: '', children: [], items: [] };
  for (const p of positions) {
    const parts = ozParts(p.oz);
    const cats = parts.slice(0, -1);
    let node = root;
    cats.forEach((nr, i) => {
      let next = node.children.find((c) => c.nr === nr);
      if (!next) {
        next = { nr, title: headingText((p.path || [])[i], nr), children: [], items: [] };
        node.children.push(next);
      }
      node = next;
    });
    node.items.push({ pos: p, nr: parts.length ? parts[parts.length - 1] : String(node.items.length + 1) });
  }
  return root;
}

// ------------------------------------------------------------ GAEB DA XML

function paragraphs(text) {
  return String(text || '')
    .split('\n')
    .map((l) => `<p><span>${esc(l)}</span></p>`)
    .join('');
}

function positionsToGaeb(positions, title) {
  const tree = buildTree(positions);
  // Ebenen-Längen für BoQBkdn
  const lens = [];
  let itemLen = 1;
  (function measure(node, depth) {
    for (const c of node.children) {
      lens[depth] = Math.max(lens[depth] || 1, c.nr.length);
      measure(c, depth + 1);
    }
    for (const it of node.items) itemLen = Math.max(itemLen, it.nr.length);
  })(tree, 0);
  let id = 0;
  const nextId = () => `TC${(++id).toString().padStart(6, '0')}`;
  const qty = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? '' : `<Qty>${Number(n).toFixed(3)}</Qty>`);

  const body = (node) => {
    let x = '<BoQBody>';
    for (const c of node.children) {
      x += `<BoQCtgy ID="${nextId()}" RNoPart="${esc(c.nr)}"><LblTx>${paragraphs(c.title)}</LblTx>${body(c)}</BoQCtgy>`;
    }
    if (node.items.length) {
      x += '<Itemlist>';
      for (const { pos, nr } of node.items) {
        x +=
          `<Item ID="${nextId()}" RNoPart="${esc(nr)}">${qty(pos.menge)}<QU>${esc(pos.einheit || '')}</QU>` +
          `<Description><CompleteText><DetailTxt><Text>${paragraphs(pos.langtext)}</Text></DetailTxt>` +
          `<OutlineText><OutlTxt><TextOutlTxt>${paragraphs(pos.kurztext)}</TextOutlTxt></OutlTxt></OutlineText>` +
          '</CompleteText></Description></Item>';
      }
      x += '</Itemlist>';
    }
    return x + '</BoQBody>';
  };

  const bkdn =
    lens.map((l) => `<BoQBkdn><Type>BoQLevel</Type><Length>${l}</Length><Num>Yes</Num></BoQBkdn>`).join('') +
    `<BoQBkdn><Type>Item</Type><Length>${itemLen}</Length><Num>Yes</Num></BoQBkdn>`;
  const now = new Date().toISOString();
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<GAEB xmlns="http://www.gaeb.de/GAEB_DA_XML/DA83/3.3">' +
    `<GAEBInfo><Version>3.3</Version><Date>${now.slice(0, 10)}</Date><Time>${now.slice(11, 19)}</Time><ProgSystem>Tendercheck</ProgSystem></GAEBInfo>` +
    `<PrjInfo><NamePrj>${esc(title)}</NamePrj></PrjInfo>` +
    `<Award><DP>83</DP><BoQ ID="${nextId()}"><BoQInfo><Name>${esc(title)}</Name>${bkdn}</BoQInfo>${body(tree)}</BoQ></Award>` +
    '</GAEB>\n';
  return Buffer.from(xml, 'utf8');
}

// ------------------------------------------------------------ ÖNORM A 2063

function onormNumber(p) {
  const parts = ozParts(p.oz);
  if (parts.length === 2) parts.splice(1, 0, '00'); // LG.Pos → LG.00.Pos (ÖNORM verlangt LG und ULG)
  while (parts.length < 3) parts.unshift('00');
  return { lg: parts[0], ulg: parts[1], nr: parts.slice(2).join('.') };
}

function positionsToOnorm(positions, title) {
  const lgs = [];
  for (const p of positions) {
    const n = onormNumber(p);
    let lg = lgs.find((x) => x.nr === n.lg);
    if (!lg) {
      lg = { nr: n.lg, title: headingText((p.path || [])[0], n.lg), ulgs: [] };
      lgs.push(lg);
    }
    let ulg = lg.ulgs.find((x) => x.nr === n.ulg);
    if (!ulg) {
      ulg = { nr: n.ulg, title: headingText((p.path || [])[1], `${n.lg}.${n.ulg}`), items: [] };
      lg.ulgs.push(ulg);
    }
    ulg.items.push({ pos: p, nr: n.nr });
  }
  const props = (p) =>
    '<pos-eigenschaften>' +
    `<stichwort>${esc(p.kurztext)}</stichwort>` +
    `<langtext>${paragraphs(p.langtext).replace(/<\/?span>/g, '')}</langtext>` +
    `<einheit>${esc(p.einheit || '')}</einheit>` +
    (p.menge != null && Number.isFinite(Number(p.menge)) ? `<lv-menge>${Number(p.menge).toFixed(3)}</lv-menge>` : '') +
    '</pos-eigenschaften>';
  let x =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<onlv xmlns="http://www.oenorm.at/schema/A2063/2015-07-15" version="2015-07"><ausschreibungs-lv>' +
    `<kenndaten><lvbezeichnung>${esc(title)}</lvbezeichnung></kenndaten><gliederung-lg>`;
  for (const lg of lgs) {
    x += `<lg nr="${esc(lg.nr)}"><lg-eigenschaften><ueberschrift>${esc(lg.title)}</ueberschrift></lg-eigenschaften><ulg-liste>`;
    for (const ulg of lg.ulgs) {
      x += `<ulg nr="${esc(ulg.nr)}"><ulg-eigenschaften><ueberschrift>${esc(ulg.title)}</ueberschrift></ulg-eigenschaften><positionen>`;
      for (const { pos, nr } of ulg.items) x += `<ungeteilteposition nr="${esc(nr)}">${props(pos)}</ungeteilteposition>`;
      x += '</positionen></ulg>';
    }
    x += '</ulg-liste></lg>';
  }
  x += '</gliederung-lg></ausschreibungs-lv></onlv>\n';
  return Buffer.from(x, 'utf8');
}

// ------------------------------------------------------------ GAEB 90

// Codepage 437 (DOS); ³ gibt es dort nicht und wird als 3 geschrieben
const CP437 = { ä: 0x84, ö: 0x94, ü: 0x81, Ä: 0x8e, Ö: 0x99, Ü: 0x9a, ß: 0xe1, '°': 0xf8, '²': 0xfd, 'µ': 0xe6, '³': 0x33, '€': 0x45 };

function cp437(str) {
  const out = [];
  for (const ch of str) {
    if (CP437[ch]) out.push(CP437[ch]);
    else {
      const c = ch.charCodeAt(0);
      out.push(c < 128 ? c : 0x3f);
    }
  }
  return Buffer.from(out);
}

function wrap(text, width) {
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    let line = raw.replace(/\s+$/, '');
    if (!line) {
      lines.push('');
      continue;
    }
    while (line.length > width) {
      let cut = line.lastIndexOf(' ', width);
      if (cut < width / 2) cut = width;
      lines.push(line.slice(0, cut).replace(/\s+$/, ''));
      line = line.slice(cut).replace(/^\s+/, '');
    }
    lines.push(line);
  }
  return lines;
}

function positionsToGaeb90(positions, title) {
  // Einheitliche Ebenentiefe und -breiten für die OZ-Maske (max. 9 Stellen)
  const depth = Math.max(1, ...positions.map((p) => ozParts(p.oz).length));
  const widths = new Array(depth).fill(1);
  // Positionen: Bereichsebenen links, Positionsnummer immer in der letzten Ebene
  const levels = (parts, isItem) => {
    const out = new Array(depth).fill('');
    if (isItem) {
      parts.slice(0, -1).forEach((s, i) => (out[i] = s));
      out[depth - 1] = parts[parts.length - 1] || '';
    } else parts.forEach((s, i) => (out[i] = s));
    return out;
  };
  for (const p of positions) {
    levels(ozParts(p.oz), true).forEach((s, i) => (widths[i] = Math.max(widths[i], s.length)));
  }
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > 9) {
    throw new Error(
      `Die Ordnungszahlen sind für GAEB 90 zu lang (${total} Stellen, erlaubt sind 9). Bitte als GAEB DA XML, ÖNORM oder Excel exportieren.`
    );
  }
  const mask = widths.map((w, i) => (i === depth - 1 ? 'P' : String(i + 1)).repeat(w)).join('');
  const ozField = (parts, isItem) =>
    levels(parts, isItem).map((s, i) => s.padStart(widths[i], ' ')).join('').padEnd(9, ' ');

  const records = [];
  const rec = (sa, data) => records.push(sa + String(data).slice(0, 72).padEnd(72, ' '));
  rec('00', `   ${mask.padEnd(9, ' ')}  ${String(title || 'Tendercheck').slice(0, 56)}`);

  const tree = buildTree(positions);
  const walk = (node, prefix) => {
    for (const c of node.children) {
      const parts = [...prefix, c.nr];
      rec('11', ozField(parts, false));
      if (c.title) rec('12', c.title);
      walk(c, parts);
      rec('31', ozField(parts, false));
    }
    for (const { pos, nr } of node.items) {
      const parts = [...prefix, nr];
      let menge = '';
      if (pos.menge != null && Number.isFinite(Number(pos.menge))) {
        menge = String(Math.round(Number(pos.menge) * 1000)).padStart(11, '0').slice(-11);
      }
      // Spalten 3–11 OZ, 12–23 frei, 24–34 Menge (3 Nachkommastellen), 35–38 Einheit
      rec('21', ozField(parts, true) + ' '.repeat(12) + menge.padEnd(11, ' ') + String(pos.einheit || '').slice(0, 4));
      for (const l of wrap(pos.kurztext, 72).slice(0, 2)) rec('25', l);
      for (const l of wrap(pos.langtext, 72)) rec('26', l);
    }
  };
  walk(tree, []);
  rec('99', '');
  const text = records.map((r, i) => r + String(i + 1).padStart(6, '0')).join('\r\n') + '\r\n';
  return cp437(text);
}

// ------------------------------------------------------------ Einstieg

/**
 * @param lv      geladenes LV (aus loadLv / Sitzung)
 * @param format  'xlsx' | 'gaeb' | 'onorm' | 'gaeb90'
 * @returns {Promise<Buffer>}
 */
async function exportLv(lv, format) {
  const title = lv.title || 'LV';
  if (!FORMATS[format]) throw new Error(`Unbekanntes Exportformat: ${format}`);
  if (format === lv.format && lv.writable !== false && ['xlsx', 'gaeb', 'onorm'].includes(format)) {
    const { buffer } = await serializeLv(lv);
    return buffer;
  }
  switch (format) {
    case 'xlsx':
      return positionsToXlsx(lv.positions, title);
    case 'gaeb':
      return positionsToGaeb(lv.positions, title);
    case 'onorm':
      return positionsToOnorm(lv.positions, title);
    case 'gaeb90':
      return positionsToGaeb90(lv.positions, title);
  }
}

/** Formatkennung aus Dateiendung (für "Speichern unter" ohne Auswahl). */
function formatFromPath(p) {
  const ext = String(p).toLowerCase().split('.').pop();
  if (ext === 'xlsx') return 'xlsx';
  if (/^x8\d$/.test(ext)) return 'gaeb';
  if (ext === 'onlv') return 'onorm';
  if (/^d8\d$/.test(ext)) return 'gaeb90';
  return null;
}

module.exports = { FORMATS, exportLv, formatFromPath, positionsToGaeb, positionsToOnorm, positionsToGaeb90 };

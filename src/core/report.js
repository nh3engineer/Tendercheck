'use strict';

/**
 * HTML-Prüfbericht für den PDF-Export (wird von Electron mit printToPDF
 * gedruckt). Alle Markierungen der interaktiven Ansicht sind enthalten.
 */

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const nl = (s) => esc(s).replace(/\n/g, '<br>');

function fmtQty(p) {
  if (!p) return '';
  const m = p.menge == null ? '' : Number(p.menge).toLocaleString('de-AT', { maximumFractionDigits: 3 });
  return `${m} ${esc(p.einheit || '')}`.trim();
}

function diffHtml(parts) {
  return parts
    .map((p) => {
      const v = nl(p.value);
      if (p.added) return `<ins>${v}</ins>`;
      if (p.removed) return `<del>${v}</del>`;
      return v;
    })
    .join('');
}

/** Text mit markierten Rechtschreib-Fundstellen. */
function markSpelling(text, issues) {
  if (!issues.length) return nl(text);
  const sorted = [...issues].sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const i of sorted) {
    if (i.start < pos) continue;
    out += nl(text.slice(pos, i.start));
    const sug = i.suggestions && i.suggestions[0] ? ` title="Vorschlag: ${esc(i.suggestions[0])}"` : '';
    out += `<mark class="sp"${sug}>${esc(text.slice(i.start, i.end))}</mark>`;
    pos = i.end;
  }
  return out + nl(text.slice(pos));
}

const STATUS_LABEL = {
  gleich: 'Unverändert',
  'geändert': 'Geändert',
  verschoben: 'Umnummeriert',
  neu: 'Neu (nicht im Standard)',
  fehlt: 'Fehlt (nur im Standard)',
};

const SEVERITY_LABEL = { fehler: 'Fehler', warnung: 'Warnung', hinweis: 'Hinweis' };

/**
 * @param {object} snap Session-Snapshot
 * @param {object} opts { themeCss, logoDataUrl, companyName, projectName, includeUnchanged }
 */
function buildReportHtml(snap, opts = {}) {
  const rows = opts.includeUnchanged ? snap.rows : snap.rows.filter((r) => r.status !== 'gleich');
  const spellingByPos = new Map();
  for (const i of snap.spelling) {
    if (!spellingByPos.has(i.posId)) spellingByPos.set(i.posId, []);
    spellingByPos.get(i.posId).push(i);
  }
  const s = snap.summary;
  const pf = [...snap.plausibility.findings, ...(snap.plausibility.aiFindings || [])];
  const count = (sev) => pf.filter((f) => f.severity === sev).length;
  const date = new Date().toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short' });
  const ozOf = new Map(snap.rows.filter((r) => r.neu).map((r) => [r.neu.id, r.neu.oz]));

  const rowHtml = (r) => {
    const n = r.neu;
    const st = r.std;
    const issues = n ? spellingByPos.get(n.id) || [] : [];
    const kurzIssues = issues.filter((i) => i.field === 'kurztext');
    const langIssues = issues.filter((i) => i.field === 'langtext');
    let body;
    if (r.status === 'geändert' && r.diff) {
      body = `
        <div class="kurz">${r.diff.kurztext ? diffHtml(r.diff.kurztext) : markSpelling(n.kurztext, kurzIssues)}</div>
        ${r.diff.langtext ? `<div class="lang">${diffHtml(r.diff.langtext)}</div>` : n.langtext ? `<div class="lang">${markSpelling(n.langtext, langIssues)}</div>` : ''}`;
    } else if (n) {
      body = `<div class="kurz">${markSpelling(n.kurztext, kurzIssues)}</div>${n.langtext ? `<div class="lang">${markSpelling(n.langtext, langIssues)}</div>` : ''}`;
    } else {
      body = `<div class="kurz">${nl(st.kurztext)}</div>${st.langtext ? `<div class="lang">${nl(st.langtext)}</div>` : ''}`;
    }
    const qtyChanged = r.changes.includes('menge') || r.changes.includes('einheit');
    const qty = qtyChanged
      ? `<del>${fmtQty(st)}</del><br><ins>${fmtQty(n)}</ins>`
      : fmtQty(n || st);
    const ozCell = r.changes.includes('oz') ? `<del>${esc(st.oz)}</del><br><ins>${esc(n.oz)}</ins>` : esc((n || st).oz);
    const spellNote = issues.length ? `<div class="note">Rechtschreibung: ${issues.map((i) => `${esc(i.word)}${i.suggestions[0] ? ' → ' + esc(i.suggestions[0]) : ''}`).join(', ')}</div>` : '';
    return `<tr class="st-${r.status.replace('ä', 'ae')}">
      <td class="oz">${ozCell}</td>
      <td><span class="badge b-${r.status.replace('ä', 'ae')}">${STATUS_LABEL[r.status]}</span>${body}${spellNote}</td>
      <td class="qty">${qty}</td>
    </tr>`;
  };

  const plHtml = pf.length
    ? pf
        .map(
          (f) => `<div class="finding f-${f.severity}">
        <div class="ftitle"><span class="sev">${SEVERITY_LABEL[f.severity]}</span> ${esc(f.category)}: ${esc(f.title)}</div>
        ${f.detail ? `<div class="fdetail">${nl(f.detail)}</div>` : ''}
        ${f.reportExcerpt ? `<div class="quote">Bericht: „${esc(f.reportExcerpt)}“</div>` : ''}
        ${f.posIds && f.posIds.length ? `<div class="fpos">Positionen: ${f.posIds.map((id) => esc(ozOf.get(id) || '')).filter(Boolean).join(', ')}</div>` : ''}
      </div>`
        )
        .join('')
    : `<p class="muted">${snap.report ? 'Keine Auffälligkeiten gefunden.' : 'Kein technischer Bericht ausgewählt.'}</p>`;

  const autoHtml = snap.autoFixes.filter((f) => !f.undone).length
    ? `<table class="simple"><thead><tr><th>OZ</th><th>Feld</th><th>Vorher</th><th>Nachher</th></tr></thead><tbody>${snap.autoFixes
        .filter((f) => !f.undone)
        .map((f) => `<tr><td>${esc(f.oz)}</td><td>${f.field === 'kurztext' ? 'Kurztext' : 'Langtext'}</td><td><del>${esc(f.from)}</del></td><td><ins>${esc(f.to)}</ins></td></tr>`)
        .join('')}</tbody></table>`
    : '<p class="muted">Keine automatischen Korrekturen.</p>';

  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8">
<title>Prüfbericht ${esc(opts.projectName || '')}</title>
<style>
${opts.themeCss || ''}
@page { size: A4; margin: 16mm 14mm 18mm 14mm; }
* { box-sizing: border-box; }
body { font-family: var(--font-body); color: var(--text); background: #fff; font-size: 9.5pt; line-height: 1.4; margin: 0; }
header { display: flex; justify-content: space-between; align-items: center; padding-bottom: 8px; margin-bottom: 14px; position: relative; }
header::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 4px; background: var(--gradient); }
header img { height: 34px; }
header .meta { text-align: right; font-size: 8.5pt; color: var(--text-muted); }
h1 { font-family: var(--font-heading); font-size: 17pt; margin: 0 0 4px; color: var(--brand-dark); }
h2 { font-family: var(--font-heading); font-size: 12.5pt; color: var(--brand-dark); border-bottom: 1px solid var(--border); padding-bottom: 3px; margin: 20px 0 8px; page-break-after: avoid; }
.files { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 8.5pt; }
.files td { padding: 2px 6px 2px 0; vertical-align: top; }
.files td:first-child { color: var(--text-muted); width: 130px; }
.kpis { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
.kpi { border: 1px solid var(--border); border-left: 4px solid var(--brand); padding: 6px 10px; min-width: 105px; border-radius: 4px; }
.kpi b { display: block; font-size: 14pt; }
.kpi span { font-size: 8pt; color: var(--text-muted); }
.kpi.k-geaendert { border-left-color: var(--st-changed); } .kpi.k-neu { border-left-color: var(--st-added); } .kpi.k-fehlt { border-left-color: var(--st-missing); }
.kpi.k-sp { border-left-color: var(--st-spelling); } .kpi.k-pl { border-left-color: var(--st-error); }
table.lv { width: 100%; border-collapse: collapse; }
table.lv th { text-align: left; background: var(--gradient); color: var(--on-gradient); padding: 5px 6px; font-size: 8.5pt; }
table.lv td { border-bottom: 1px solid var(--border); padding: 6px; vertical-align: top; }
table.lv tr { page-break-inside: avoid; }
td.oz { width: 78px; font-family: var(--font-mono); font-size: 8.5pt; white-space: nowrap; }
td.qty { width: 80px; text-align: right; white-space: nowrap; }
tr.st-geaendert td:first-child { box-shadow: inset 4px 0 0 var(--st-changed); }
tr.st-neu td:first-child { box-shadow: inset 4px 0 0 var(--st-added); }
tr.st-fehlt td:first-child { box-shadow: inset 4px 0 0 var(--st-missing); }
tr.st-fehlt td { color: var(--text-muted); }
tr.st-verschoben td:first-child { box-shadow: inset 4px 0 0 var(--st-moved); }
.kurz { font-weight: 600; margin-top: 2px; }
.lang { margin-top: 3px; color: #333; }
.note { margin-top: 4px; font-size: 8pt; color: var(--st-spelling); }
ins { background: var(--ins-bg); color: var(--ins-fg); text-decoration: underline; }
del { background: var(--del-bg); color: var(--del-fg); text-decoration: line-through; }
mark.sp { background: transparent; color: inherit; text-decoration: underline wavy var(--st-spelling); text-underline-offset: 2px; }
.badge { display: inline-block; font-size: 7.5pt; font-weight: 600; padding: 1px 6px; border-radius: 9px; color: #fff; background: #888; }
.b-geaendert { background: var(--st-changed); } .b-neu { background: var(--st-added); } .b-fehlt { background: var(--st-missing); } .b-verschoben { background: var(--st-moved); } .b-gleich { background: #9aa3ab; }
.finding { border: 1px solid var(--border); border-left: 4px solid var(--st-hint); border-radius: 4px; padding: 6px 9px; margin-bottom: 6px; page-break-inside: avoid; }
.f-fehler { border-left-color: var(--st-error); } .f-warnung { border-left-color: var(--st-warning); }
.ftitle { font-weight: 600; } .sev { text-transform: uppercase; font-size: 7.5pt; letter-spacing: .04em; color: var(--text-muted); margin-right: 4px; }
.fdetail, .fpos { font-size: 8.5pt; margin-top: 2px; } .quote { font-size: 8.5pt; color: var(--text-muted); font-style: italic; margin-top: 2px; }
table.simple { border-collapse: collapse; width: 100%; font-size: 8.5pt; } table.simple th, table.simple td { border-bottom: 1px solid var(--border); padding: 3px 6px; text-align: left; }
.muted { color: var(--text-muted); }
.legend { font-size: 8pt; color: var(--text-muted); margin: 4px 0 8px; } .legend > * { margin-right: 10px; }
</style></head>
<body>
<header>
  <div>${opts.logoDataUrl ? `<img src="${opts.logoDataUrl}" alt="Logo">` : ''}</div>
  <div class="meta">${esc(opts.companyName || '')}<br>Erstellt am ${esc(date)}</div>
</header>
<h1>LV-Prüfbericht${opts.projectName ? ' – ' + esc(opts.projectName) : ''}</h1>
<table class="files">
  <tr><td>Standard-LV</td><td>${esc(snap.standard.fileName)} (${esc(snap.standard.formatLabel)}, ${snap.standard.count} Pos.)</td></tr>
  <tr><td>Neues LV</td><td>${esc(snap.neu.fileName)} (${esc(snap.neu.formatLabel)}, ${snap.neu.count} Pos.)</td></tr>
  <tr><td>Geprüfte Fassung</td><td>${esc(snap.neu.workingPath || '')}</td></tr>
  <tr><td>Technischer Bericht</td><td>${snap.report ? esc(snap.report.fileName) : '–'}</td></tr>
</table>
<div class="kpis">
  <div class="kpi k-geaendert"><b>${s['geändert']}</b><span>geändert</span></div>
  <div class="kpi k-neu"><b>${s.neu}</b><span>neu</span></div>
  <div class="kpi k-fehlt"><b>${s.fehlt}</b><span>fehlen</span></div>
  <div class="kpi"><b>${s.gleich + s.verschoben}</b><span>unverändert</span></div>
  <div class="kpi k-sp"><b>${snap.spelling.length}</b><span>Rechtschreibung offen</span></div>
  <div class="kpi k-pl"><b>${count('fehler')} / ${count('warnung')}</b><span>Plausibilität Fehler / Warnungen</span></div>
</div>

<h2>1. Vergleich Standard-LV ↔ neues LV</h2>
<div class="legend"><ins>eingefügt</ins><del>entfernt</del><mark class="sp">Rechtschreibung</mark></div>
${rows.length ? `<table class="lv"><thead><tr><th>OZ</th><th>Position</th><th style="text-align:right">Menge</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table>` : '<p class="muted">Keine Abweichungen.</p>'}

<h2>2. Plausibilität technischer Bericht ↔ LV</h2>
${snap.plausibility.aiRun && !snap.plausibility.aiRun.error ? `<p class="muted" style="font-size:8.5pt">Regelbasierte Prüfung und KI-Prüfung (${esc(snap.plausibility.aiRun.provider)}, ${esc(snap.plausibility.aiRun.model || '')}). KI-Befunde sind mit „KI“ gekennzeichnet und fachlich zu prüfen.</p>` : ''}
${plHtml}

<h2>3. Rechtschreibung</h2>
<p><b>Automatisch korrigiert:</b></p>
${autoHtml}
<p><b>Offene Fundstellen:</b> ${snap.spelling.length ? '' : '<span class="muted">keine</span>'}</p>
${snap.spelling.length ? `<table class="simple"><thead><tr><th>OZ</th><th>Wort</th><th>Vorschläge</th><th>Kontext</th></tr></thead><tbody>${snap.spelling
    .map((i) => `<tr><td>${esc(i.oz)}</td><td><mark class="sp">${esc(i.word)}</mark></td><td>${esc(i.suggestions.slice(0, 3).join(', '))}</td><td class="muted">${esc(i.context.before)}<b>${esc(i.word)}</b>${esc(i.context.after)}</td></tr>`)
    .join('')}</tbody></table>` : ''}
</body></html>`;
}

module.exports = { buildReportHtml };

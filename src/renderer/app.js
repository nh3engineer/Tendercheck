'use strict';

/* global api */

// ------------------------------------------------------------ Zustand

const state = {
  init: null,
  view: 'projekt',
  scan: null,
  selection: { standard: null, neu: null, report: null },
  fromOriginal: false,
  autoCorrect: true,
  snap: null,
  filter: 'abweichungen',
  search: '',
  selectedKey: null,
  confirmDelete: false,
};

const STATUS = {
  gleich: { label: 'Unverändert', cls: 's-gleich' },
  'geändert': { label: 'Geändert', cls: 's-geaendert' },
  verschoben: { label: 'Umnummeriert', cls: 's-verschoben' },
  neu: { label: 'Neu', cls: 's-neu' },
  fehlt: { label: 'Fehlt im neuen LV', cls: 's-fehlt' },
};
const SEV = { fehler: 'Fehler', warnung: 'Warnung', hinweis: 'Hinweis' };
const FIELD = { kurztext: 'Kurztext', langtext: 'Langtext' };

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = (s) => esc(s).replace(/\n/g, '<br>');
const base = (p) => (p ? String(p).split(/[\\/]/).pop() : '');
const fmtQty = (p) =>
  p ? `${p.menge == null ? '–' : Number(p.menge).toLocaleString('de-AT', { maximumFractionDigits: 3 })} ${esc(p.einheit || '')}` : '';

// ------------------------------------------------------------ Hilfen

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isError ? 6000 : 2800);
}

async function busy(text, fn) {
  $('#busy-text').textContent = text;
  $('#busy').hidden = false;
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
    return undefined;
  } finally {
    $('#busy').hidden = true;
  }
}

/** Server-Aufruf, der einen neuen Snapshot liefert. */
async function mutate(text, fn, okMsg) {
  const snap = await busy(text, fn);
  if (snap) {
    state.snap = snap;
    if (okMsg) toast(okMsg);
    render();
  }
  return snap;
}

function diffHtml(parts) {
  return parts
    .map((p) => (p.added ? `<ins>${nl(p.value)}</ins>` : p.removed ? `<del>${nl(p.value)}</del>` : nl(p.value)))
    .join('');
}

function markSpelling(text, issues) {
  if (!issues || !issues.length) return nl(text);
  let out = '';
  let pos = 0;
  for (const i of [...issues].sort((a, b) => a.start - b.start)) {
    if (i.start < pos) continue;
    out += nl(text.slice(pos, i.start)) + `<mark class="sp" title="${esc(i.suggestions.slice(0, 3).join(', '))}">${esc(text.slice(i.start, i.end))}</mark>`;
    pos = i.end;
  }
  return out + nl(text.slice(pos));
}

function spellingFor(posId) {
  return state.snap ? state.snap.spelling.filter((i) => i.posId === posId) : [];
}

function allFindings() {
  if (!state.snap) return [];
  return [...state.snap.plausibility.findings, ...(state.snap.plausibility.aiFindings || [])];
}

function findingsFor(posId) {
  return allFindings().filter((f) => f.posIds.includes(posId));
}

// ------------------------------------------------------------ Rahmen

function renderChrome() {
  const s = state.snap;
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === state.view);
    if (['vergleich', 'rechtschreibung', 'plausibilitaet'].includes(b.dataset.view)) b.disabled = !s;
  });
  document.querySelectorAll('[data-action="save-as"],[data-action="export-pdf"]').forEach((b) => (b.disabled = !s));
  const setBadge = (id, n, okWhenZero) => {
    const el = $(id);
    el.textContent = s ? String(n) : '';
    el.classList.toggle('ok', okWhenZero && n === 0);
  };
  if (s) {
    setBadge('#b-vergleich', s.summary['geändert'] + s.summary.neu + s.summary.fehlt, true);
    setBadge('#b-rechtschreibung', s.spelling.length, true);
    setBadge('#b-plausibilitaet', allFindings().filter((f) => f.severity !== 'hinweis').length, true);
    $('#project-info').textContent = `${state.scan ? state.scan.name + ' · ' : ''}${s.neu.fileName} ↔ ${s.standard.fileName}`;
    $('#save-state').textContent = s.lastSaved
      ? `Gespeichert ${new Date(s.lastSaved).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })} · ${base(s.neu.workingPath)}`
      : '';
    $('#save-state').title = s.neu.workingPath || '';
  } else {
    ['#b-vergleich', '#b-rechtschreibung', '#b-plausibilitaet'].forEach((id) => ($(id).textContent = ''));
    $('#project-info').textContent = state.scan ? state.scan.name : '';
    $('#save-state').textContent = '';
  }
}

function render() {
  renderChrome();
  const main = $('#main');
  const views = { projekt: viewProjekt, vergleich: viewVergleich, rechtschreibung: viewRechtschreibung, plausibilitaet: viewPlausibilitaet, einstellungen: viewEinstellungen };
  main.innerHTML = (views[state.view] || viewProjekt)();
  if (state.view === 'vergleich') {
    const sel = document.querySelector('.pos-row.selected');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }
}

// ------------------------------------------------------------ Projekt

function fileOptions(kind) {
  const files = state.scan ? state.scan.files : [];
  const current = state.selection[kind];
  const list = files.filter((f) => (kind === 'report' ? /\.(pdf|docx|docm|txt)$/i.test(f.name) : true));
  const opts = list.map((f) => `<option value="${esc(f.path)}" ${f.path === current ? 'selected' : ''}>${esc(f.rel)}</option>`);
  if (current && !list.some((f) => f.path === current)) opts.unshift(`<option value="${esc(current)}" selected>${esc(current)}</option>`);
  const none = kind === 'report' ? '— ohne technischen Bericht —' : '— bitte wählen —';
  return `<option value="">${none}</option>${opts.join('')}`;
}

function viewProjekt() {
  const s = state.snap;
  const recent = (state.init.settings.letzteProjekte || []).filter((f) => !state.scan || f !== state.scan.folder);
  const hasCopy = state.scan && state.selection.neu && state.scan.workingCopies.some((c) => base(c).startsWith(base(state.selection.neu).replace(/\.[^.]+$/, '') + '_geprüft'));
  return `<div class="page">
    <h1>Projekt</h1>
    <p class="lead">Projektordner wählen. Tendercheck erkennt Standard-LV, neues LV und technischen Bericht automatisch; die Zuordnung lässt sich jederzeit ändern.</p>

    <div class="card">
      <h2>Projektordner</h2>
      <div class="folder-box">
        <div class="folder-path">${state.scan ? esc(state.scan.folder) : '<span class="muted">Noch kein Ordner gewählt</span>'}</div>
        <button class="btn" data-action="pick-folder">Ordner wählen …</button>
      </div>
      ${recent.length ? `<div class="recent"><span class="muted small">Zuletzt:</span>${recent.slice(0, 6).map((f) => `<button data-action="open-recent" data-path="${esc(f)}" title="${esc(f)}">${esc(base(f))}</button>`).join('')}</div>` : ''}
    </div>

    ${state.scan ? `<div class="card">
      <h2>Dateien</h2>
      <div class="file-grid">
        <label>Standard-LV<small>Vorlage / Referenz</small></label>
        <select data-select="standard">${fileOptions('standard')}</select>
        <button class="btn btn-secondary btn-sm" data-action="pick-file" data-kind="standard">Andere Datei …</button>
        <label>Neues LV<small>wird geprüft und korrigiert</small></label>
        <select data-select="neu">${fileOptions('neu')}</select>
        <button class="btn btn-secondary btn-sm" data-action="pick-file" data-kind="neu">Andere Datei …</button>
        <label>Technischer Bericht<small>optional, für Plausibilität</small></label>
        <select data-select="report">${fileOptions('report')}</select>
        <button class="btn btn-secondary btn-sm" data-action="pick-file" data-kind="report">Andere Datei …</button>
      </div>
      <label class="check"><input type="checkbox" data-toggle="autoCorrect" ${state.autoCorrect ? 'checked' : ''}> Eindeutige Rechtschreibfehler automatisch korrigieren</label>
      ${hasCopy ? `<div class="notice">Für dieses LV gibt es bereits eine geprüfte Fassung. Die Bearbeitung wird dort fortgesetzt.
        <label class="check" style="margin-top:6px"><input type="checkbox" data-toggle="fromOriginal" ${state.fromOriginal ? 'checked' : ''}> Stattdessen neu vom Original beginnen (bisherige Änderungen werden überschrieben)</label></div>` : ''}
      <div class="row" style="margin-top:18px">
        <button class="btn btn-lg" data-action="run" ${state.selection.standard && state.selection.neu ? '' : 'disabled'}>Prüfung starten</button>
        <span class="muted small">Das Original bleibt unverändert. Korrekturen werden in <b>&lt;Name&gt;_geprüft</b> im selben Ordner gespeichert.</span>
      </div>
    </div>` : ''}

    ${s ? viewSummary(s) : ''}
  </div>`;
}

function viewSummary(s) {
  const pf = s.plausibility.findings;
  const warn = [...(s.standard.warnings || []), ...(s.neu.warnings || [])];
  return `<div class="card">
    <h2>Ergebnis</h2>
    ${s.resumed ? '<p class="small muted">Fortgesetzt mit der bereits geprüften Fassung.</p>' : ''}
    <div class="kpi-row">
      <button class="kpi c-changed" data-goto="vergleich" data-filter="geändert"><b>${s.summary['geändert']}</b><span>Positionen geändert</span></button>
      <button class="kpi c-added" data-goto="vergleich" data-filter="neu"><b>${s.summary.neu}</b><span>neu gegenüber Standard</span></button>
      <button class="kpi c-missing" data-goto="vergleich" data-filter="fehlt"><b>${s.summary.fehlt}</b><span>Standardpositionen fehlen</span></button>
      <button class="kpi" data-goto="vergleich" data-filter="alle"><b>${s.summary.gleich + s.summary.verschoben}</b><span>unverändert</span></button>
      <button class="kpi c-spell" data-goto="rechtschreibung"><b>${s.spelling.length}</b><span>Rechtschreibung offen · ${s.autoFixes.filter((f) => !f.undone).length} automatisch korrigiert</span></button>
      <button class="kpi c-error" data-goto="plausibilitaet"><b>${pf.filter((f) => f.severity === 'fehler').length} / ${pf.filter((f) => f.severity === 'warnung').length}</b><span>Plausibilität Fehler / Warnungen</span></button>
    </div>
    <p class="small muted" style="margin-top:14px">Standard: ${esc(s.standard.fileName)} (${esc(s.standard.formatLabel)}, ${s.standard.count} Pos.) · Neu: ${esc(s.neu.fileName)} (${esc(s.neu.formatLabel)}, ${s.neu.count} Pos.)${s.report ? ` · Bericht: ${esc(s.report.fileName)}` : ''}</p>
    <p class="small">Geprüfte Fassung: <button class="link" data-action="show-file" data-path="${esc(s.neu.workingPath)}">${esc(s.neu.workingPath)}</button></p>
    ${warn.length ? `<div class="notice warn">${warn.map(esc).join('<br>')}</div>` : ''}
    ${s.failedInserts && s.failedInserts.length ? `<div class="notice warn">Folgende übernommene Positionen konnten keiner Gliederung zugeordnet werden: ${s.failedInserts.map(esc).join(', ')}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------ Vergleich

const FILTERS = [
  ['abweichungen', 'Abweichungen'],
  ['geändert', 'Geändert'],
  ['neu', 'Neu'],
  ['fehlt', 'Fehlt'],
  ['rechtschreibung', 'Rechtschreibung'],
  ['alle', 'Alle'],
];

function filteredRows() {
  const s = state.snap;
  const q = state.search.trim().toLowerCase();
  const spellPos = new Set(s.spelling.map((i) => i.posId));
  return s.rows.filter((r) => {
    const f = state.filter;
    if (f === 'abweichungen' && !['geändert', 'neu', 'fehlt', 'verschoben'].includes(r.status) && !(r.neu && spellPos.has(r.neu.id))) return false;
    if (['geändert', 'neu', 'fehlt'].includes(f) && r.status !== f) return false;
    if (f === 'rechtschreibung' && !(r.neu && spellPos.has(r.neu.id))) return false;
    if (q) {
      const p = r.neu || r.std;
      if (!`${p.oz} ${p.kurztext} ${p.langtext}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });
}

function filterCount(key) {
  const s = state.snap;
  const spellPos = new Set(s.spelling.map((i) => i.posId));
  if (key === 'alle') return s.rows.length;
  if (key === 'rechtschreibung') return s.rows.filter((r) => r.neu && spellPos.has(r.neu.id)).length;
  if (key === 'abweichungen') return s.rows.filter((r) => ['geändert', 'neu', 'fehlt', 'verschoben'].includes(r.status) || (r.neu && spellPos.has(r.neu.id))).length;
  return s.summary[key];
}

function viewVergleich() {
  const rows = filteredRows();
  if (!rows.find((r) => r.key === state.selectedKey)) state.selectedKey = rows[0] ? rows[0].key : null;
  let lastGroup = null;
  const list = rows
    .map((r) => {
      const p = r.neu || r.std;
      const group = (p.path || []).join(' › ');
      const head = group !== lastGroup ? `<div class="group-head">${esc(group || 'Ohne Gliederung')}</div>` : '';
      lastGroup = group;
      const sp = r.neu ? spellingFor(r.neu.id).length : 0;
      const pl = r.neu ? findingsFor(r.neu.id).filter((f) => f.severity !== 'hinweis').length : 0;
      return `${head}<div class="pos-row st-${r.status === 'fehlt' ? 'fehlt' : ''} ${r.key === state.selectedKey ? 'selected' : ''}" data-select-row="${esc(r.key)}">
        <div class="bar ${STATUS[r.status].cls}"></div>
        <div class="oz">${esc(p.oz)}</div>
        <div class="txt" title="${esc(p.kurztext)}">${esc(p.kurztext || '(ohne Kurztext)')}</div>
        <div class="flags">${sp ? `<span class="flag sp" title="Rechtschreibung">${sp}</span>` : ''}${pl ? `<span class="flag pl" title="Plausibilität">!</span>` : ''}</div>
      </div>`;
    })
    .join('');
  const sel = state.snap.rows.find((r) => r.key === state.selectedKey);
  return `<div class="split">
    <div class="list-pane">
      <div class="list-tools">
        <div class="chips">${FILTERS.map(([k, l]) => `<button class="chip ${state.filter === k ? 'active' : ''}" data-filter-chip="${k}">${l} <b>${filterCount(k)}</b></button>`).join('')}</div>
        <input class="search" type="search" placeholder="Suchen in OZ, Kurz- und Langtext …" value="${esc(state.search)}" data-search>
      </div>
      <div class="pos-list">${list || '<div class="empty">Keine Positionen für diesen Filter.</div>'}</div>
    </div>
    <div class="detail-pane">${sel ? viewDetail(sel) : '<div class="empty">Position links auswählen.</div>'}</div>
  </div>`;
}

function viewDetail(r) {
  const n = r.neu;
  const st = r.std;
  const p = n || st;
  const issues = n ? spellingFor(n.id) : [];
  const findings = n ? findingsFor(n.id) : [];
  const stdCol = st
    ? `<div class="compare-col"><h3>Standard-LV · ${esc(st.oz)}</h3>
        <div class="kurz">${nl(st.kurztext)}</div><div class="lang">${nl(st.langtext)}</div><div class="qty">Menge: ${fmtQty(st)}</div></div>`
    : `<div class="compare-col"><h3>Standard-LV</h3><div class="muted">Diese Position gibt es im Standard-LV nicht.</div></div>`;
  let newCol;
  if (!n) newCol = `<div class="compare-col"><h3>Neues LV</h3><div class="muted">Diese Standardposition fehlt im neuen LV.</div></div>`;
  else if (r.diff) {
    newCol = `<div class="compare-col"><h3>Neues LV · Unterschiede</h3>
      <div class="kurz">${r.diff.kurztext ? diffHtml(r.diff.kurztext) : markSpelling(n.kurztext, issues.filter((i) => i.field === 'kurztext'))}</div>
      <div class="lang">${r.diff.langtext ? diffHtml(r.diff.langtext) : markSpelling(n.langtext, issues.filter((i) => i.field === 'langtext'))}</div>
      <div class="qty">Menge: ${r.changes.includes('menge') || r.changes.includes('einheit') ? `<del>${fmtQty(st)}</del> <ins>${fmtQty(n)}</ins>` : fmtQty(n)}</div></div>`;
  } else {
    newCol = `<div class="compare-col"><h3>Neues LV · ${esc(n.oz)}</h3>
      <div class="kurz">${markSpelling(n.kurztext, issues.filter((i) => i.field === 'kurztext'))}</div>
      <div class="lang">${markSpelling(n.langtext, issues.filter((i) => i.field === 'langtext'))}</div>
      <div class="qty">Menge: ${fmtQty(n)}</div></div>`;
  }

  const editor = n
    ? `<div class="editor">
        <h3>Position bearbeiten</h3>
        <div class="form-grid">
          <div class="field"><label>OZ</label><input data-field="oz" value="${esc(n.oz)}"></div>
          <div class="field"><label>Kurztext</label><input data-field="kurztext" value="${esc(n.kurztext)}"></div>
          <div class="field"><label>Menge</label><input data-field="menge" value="${n.menge == null ? '' : esc(String(n.menge).replace('.', ','))}"></div>
          <div class="field"><label>Einheit</label><input data-field="einheit" value="${esc(n.einheit)}"></div>
          <div class="field full"><label>Langtext</label><textarea data-field="langtext" spellcheck="true" lang="de">${esc(n.langtext)}</textarea></div>
        </div>
        <div class="editor-actions">
          <button class="btn" data-action="save-pos" data-id="${esc(n.id)}">Änderungen speichern</button>
          <span class="muted small"><span class="kbd">Strg</span>+<span class="kbd">S</span></span>
          ${st && r.status !== 'gleich' ? `<button class="btn btn-secondary" data-action="apply-std" data-id="${esc(n.id)}" data-std="${esc(st.id)}">Standardtext übernehmen</button>` : ''}
          <span class="spacer"></span>
          <button class="btn btn-danger ${state.confirmDelete ? 'confirm' : ''}" data-action="delete-pos" data-id="${esc(n.id)}">${state.confirmDelete ? 'Wirklich löschen?' : 'Position löschen'}</button>
        </div>
      </div>`
    : `<div class="editor"><h3>Fehlende Standardposition</h3>
        <p class="muted">Die Position wird mit Kurztext, Langtext, Menge und Einheit aus dem Standard-LV in das neue LV eingefügt.</p>
        <button class="btn btn-success" data-action="adopt" data-std="${esc(st.id)}">In neues LV übernehmen</button></div>`;

  const issuesHtml = issues.length
    ? `<div class="issues"><div class="section-title">Rechtschreibung (${issues.length})</div>${issues
        .map(
          (i) => `<div class="issue"><span class="word">${esc(i.word)}</span><span class="muted small">${FIELD[i.field]}</span>
          ${i.suggestions.slice(0, 4).map((sg) => `<button class="sugg" data-action="spell-apply" data-issue="${esc(i.id)}" data-repl="${esc(sg)}">${esc(sg)}</button>`).join('')}
          <button class="link small" data-action="spell-ignore" data-word="${esc(i.word)}">Ignorieren</button>
          <button class="link small" data-action="spell-learn" data-word="${esc(i.word)}">Ins Wörterbuch</button></div>`
        )
        .join('')}</div>`
    : '';
  const findingsHtml = findings.length
    ? `<div class="issues"><div class="section-title">Plausibilität (${findings.length})</div>${findings
        .map((f) => `<div class="issue"><span class="sev ${f.severity}">${SEV[f.severity]}</span><span>${esc(f.title)}</span></div>`)
        .join('')}</div>`
    : '';

  return `<div class="detail-head"><span class="badge ${STATUS[r.status].cls}">${STATUS[r.status].label}</span><h2>${esc(p.oz)} · ${esc(p.kurztext)}</h2></div>
    <div class="detail-path">${esc((p.path || []).join(' › '))}${r.changes.length ? ` · geändert: ${r.changes.map((c) => ({ oz: 'OZ', kurztext: 'Kurztext', langtext: 'Langtext', menge: 'Menge', einheit: 'Einheit' }[c])).join(', ')}` : ''}</div>
    <div class="compare-grid">${stdCol}${newCol}</div>
    ${editor}${issuesHtml}${findingsHtml}`;
}

// ------------------------------------------------------------ Rechtschreibung

function viewRechtschreibung() {
  const s = state.snap;
  const auto = s.autoFixes;
  return `<div class="page">
    <h1>Rechtschreibung</h1>
    <p class="lead">Offline-Prüfung mit deutschem und österreichischem Wörterbuch, Fachwörterbuch Kältetechnik und eigenem Wörterbuch. Eindeutige Tippfehler werden automatisch korrigiert und gespeichert.</p>
    <div class="section-title">Automatisch korrigiert (${auto.filter((f) => !f.undone).length})</div>
    <div class="list-card">${
      auto.length
        ? auto
            .map(
              (f) => `<div class="item ${f.undone ? 'done' : ''}"><div class="oz">${esc(f.oz)}</div>
              <div class="ctx"><del>${esc(f.from)}</del> → <ins>${esc(f.to)}</ins> <span class="muted small">(${FIELD[f.field]})</span></div>
              <div class="actions">${f.undone ? '<span class="muted small">rückgängig gemacht</span>' : `<button class="btn btn-secondary btn-sm" data-action="undo-auto" data-id="${esc(f.id)}">Rückgängig</button>`}
              <button class="btn btn-secondary btn-sm" data-action="goto-pos" data-pos="${esc(f.posId)}">Zur Position</button></div></div>`
            )
            .join('')
        : '<div class="empty">Keine automatischen Korrekturen.</div>'
    }</div>
    <div class="section-title">Offene Fundstellen (${s.spelling.length})</div>
    <div class="list-card">${
      s.spelling.length
        ? s.spelling
            .map(
              (i) => `<div class="item"><div class="oz">${esc(i.oz)}</div>
              <div class="ctx"><span class="muted">${esc(i.context.before)}</span><mark class="sp"><b>${esc(i.word)}</b></mark><span class="muted">${esc(i.context.after)}</span>
                <div style="margin-top:6px" class="row">${i.suggestions.length ? i.suggestions.slice(0, 5).map((sg) => `<button class="sugg" data-action="spell-apply" data-issue="${esc(i.id)}" data-repl="${esc(sg)}">${esc(sg)}</button>`).join('') : '<span class="muted small">keine Vorschläge</span>'}</div></div>
              <div class="actions"><button class="btn btn-secondary btn-sm" data-action="spell-ignore" data-word="${esc(i.word)}">Ignorieren</button>
                <button class="btn btn-secondary btn-sm" data-action="spell-learn" data-word="${esc(i.word)}">Ins Wörterbuch</button>
                <button class="btn btn-secondary btn-sm" data-action="goto-pos" data-pos="${esc(i.posId)}">Bearbeiten</button></div></div>`
            )
            .join('')
        : '<div class="empty">Keine offenen Rechtschreibfehler.</div>'
    }</div>
  </div>`;
}

// ------------------------------------------------------------ Plausibilität

function findingHtml(f, ozOf) {
  return `<div class="finding ${f.severity}">
    <div class="ft"><span class="sev ${f.severity}">${SEV[f.severity]}</span>${esc(f.category)}: ${esc(f.title)}</div>
    ${f.detail ? `<div class="fd">${nl(f.detail)}</div>` : ''}
    ${f.reportExcerpt ? `<div class="fq">Bericht: „${esc(f.reportExcerpt)}“</div>` : ''}
    ${f.posIds.length ? `<div class="fp">${f.posIds.map((id) => `<button class="btn btn-secondary btn-sm" data-action="goto-pos" data-pos="${esc(id)}">Pos. ${esc(ozOf.get(id) || '?')}</button>`).join('')}</div>` : ''}
  </div>`;
}

function viewAiCard() {
  const ai = state.ai;
  const s = state.snap;
  if (!ai) return '';
  const prov = ai.providers[ai.provider];
  const ready = !prov.needsKey || ai.hasKey;
  const run = s.plausibility.aiRun;
  const status = run
    ? run.error
      ? `<div class="notice warn">Letzte KI-Prüfung fehlgeschlagen: ${esc(run.error)}</div>`
      : `<p class="small muted">Letzte KI-Prüfung: ${esc(run.provider)} (${esc(run.model || '')}), ${new Date(run.time).toLocaleString('de-AT', { dateStyle: 'short', timeStyle: 'short' })}. Änderungen danach sind nicht berücksichtigt.</p>`
    : '';
  return `<div class="card">
    <h2>KI-Zusatzprüfung <span class="muted small" style="font-weight:400">optional</span></h2>
    <p class="small muted" style="margin-top:-6px">Bericht und LV-Texte werden an <b>${esc(prov.label)}</b> gesendet${ai.provider === 'ollama' ? ' (läuft lokal, Daten bleiben im Haus)' : ''}. Die regelbasierte Prüfung oben läuft immer zusätzlich.</p>
    ${ready ? '' : `<div class="notice warn">Für ${esc(prov.label)} ist noch kein API-Schlüssel hinterlegt. <button class="link" data-goto="einstellungen">Zu den Einstellungen</button></div>`}
    <label class="check"><input type="checkbox" data-ai-project ${ai.projectEnabled ? 'checked' : ''} ${state.scan ? '' : 'disabled'}> Für dieses Projekt bei jedem Prüfungsstart automatisch ausführen</label>
    <div class="row" style="margin-top:12px"><button class="btn" data-action="ai-run" ${ready ? '' : 'disabled'}>Jetzt mit ${esc(prov.label)} prüfen</button></div>
    ${status}
  </div>`;
}

function viewPlausibilitaet() {
  const s = state.snap;
  const pl = s.plausibility;
  const ozOf = new Map(s.rows.filter((r) => r.neu).map((r) => [r.neu.id, r.neu.oz]));
  if (!s.report) {
    return `<div class="page"><h1>Plausibilität</h1><div class="card"><p>Kein technischer Bericht ausgewählt. Im Bereich <button class="link" data-goto="projekt">Projekt</button> einen Bericht (PDF, Word oder Text) zuordnen und die Prüfung erneut starten.</p></div></div>`;
  }
  const facts = pl.facts || { refrigerants: [], params: [], components: [] };
  const ai = pl.aiFindings || [];
  return `<div class="page">
    <h1>Plausibilität</h1>
    <p class="lead">Abgleich technischer Bericht (${esc(s.report.fileName)}) ↔ neues LV: Kältemittel, Kennwerte, Komponenten und Stückzahlen.</p>
    <div class="facts">
      <div class="card"><h2>Kältemittel im Bericht</h2>${facts.refrigerants.length ? facts.refrigerants.map((r) => `<span class="tag">${esc(r)}</span>`).join('') : '<span class="muted">keine erkannt</span>'}</div>
      <div class="card"><h2>Kennwerte im Bericht</h2>${facts.params.length ? facts.params.map((p) => `<span class="tag">${esc(p.label)}: ${Number(p.value).toLocaleString('de-AT')} ${esc(p.unit)}</span>`).join('') : '<span class="muted">keine erkannt</span>'}</div>
      <div class="card"><h2>Komponenten im Bericht</h2>${facts.components.length ? facts.components.map((c) => `<span class="tag">${esc(c)}</span>`).join('') : '<span class="muted">keine erkannt</span>'}</div>
    </div>
    <div class="section-title" style="margin-top:20px">Regelbasierte Prüfung (${pl.findings.length})</div>
    <div class="list-card">${pl.findings.length ? pl.findings.map((f) => findingHtml(f, ozOf)).join('') : '<div class="empty">Keine Auffälligkeiten gefunden.</div>'}</div>
    ${viewAiCard()}
    ${pl.aiRun && !pl.aiRun.error ? `<div class="section-title">KI-Prüfung (${ai.length})</div>
    <div class="list-card">${ai.length ? ai.map((f) => findingHtml(f, ozOf)).join('') : '<div class="empty">Die KI hat keine Auffälligkeiten gemeldet.</div>'}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------ Einstellungen

function viewEinstellungen() {
  const st = state.init.settings;
  const c = state.init.company;
  return `<div class="page">
    <h1>Einstellungen</h1>
    <div class="card">
      <h2>Standard-LV-Ordner</h2>
      <p class="muted small">Ordner mit den Standard-LVs. Wird zusätzlich zum Projektordner durchsucht. ${c.standardOrdner ? `Firmenvorgabe: ${esc(c.standardOrdner)}` : ''}</p>
      <div class="folder-box"><div class="folder-path">${st.standardOrdner ? esc(st.standardOrdner) : '<span class="muted">nicht festgelegt</span>'}</div>
        <button class="btn btn-secondary" data-action="pick-std-folder">Ordner wählen …</button>
        ${st.standardOrdner ? '<button class="btn btn-secondary" data-action="clear-std-folder">Entfernen</button>' : ''}</div>
    </div>
    <div class="card">
      <h2>Rechtschreibung</h2>
      <label class="check" style="margin-top:0"><input type="checkbox" data-setting="autoKorrektur" ${st.autoKorrektur ? 'checked' : ''}> Eindeutige Tippfehler beim Start der Prüfung automatisch korrigieren</label>
      <p class="small" style="margin-top:14px"><b>Persönliches Wörterbuch</b> (${(st.woerterbuch || []).length} Wörter)</p>
      <div class="word-list">${(st.woerterbuch || []).map((w) => `<span class="tag">${esc(w)}</span>`).join('') || '<span class="muted small">leer – Wörter über „Ins Wörterbuch“ hinzufügen</span>'}</div>
    </div>
    ${viewAiSettings()}
    <div class="card">
      <h2>Info</h2>
      <p class="small">Tendercheck ${esc(state.init.version)}${c.firmenname ? ' · ' + esc(c.firmenname) : ''}</p>
      <p class="small muted">Firmen-Konfiguration: ${c.source ? esc(c.source) : 'keine (config.json neben der Tendercheck.exe oder unter %PROGRAMDATA%\\Tendercheck\\ ablegen)'}</p>
    </div>
  </div>`;
}

function viewAiSettings() {
  const ai = state.ai;
  if (!ai) return '';
  const p = ai.providers[ai.provider];
  const src = { benutzer: 'persönlich, verschlüsselt gespeichert', firma: 'aus der Firmen-Konfiguration', umgebung: 'aus einer Umgebungsvariablen' }[ai.keySource] || '';
  return `<div class="card">
    <h2>KI-Prüfung (optional)</h2>
    <p class="small muted">Zusätzliche Plausibilitätsprüfung durch ein Sprachmodell. Wird pro Projekt im Bereich Plausibilität eingeschaltet.</p>
    <div class="file-grid" style="grid-template-columns:190px 1fr">
      <label>Anbieter</label>
      <select data-ai-field="provider">${Object.entries(ai.providers).map(([k, v]) => `<option value="${k}" ${k === ai.provider ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
      <label>Modell<small>leer = ${esc(p.defaultModel)}</small></label>
      <input class="search" data-ai-field="model" value="${esc(ai.model)}" placeholder="${esc(p.defaultModel)}">
      ${ai.provider === 'ollama'
        ? `<label>Ollama-Adresse</label><input class="search" data-ai-field="baseUrl" value="${esc(ai.baseUrl)}" placeholder="http://localhost:11434">`
        : `<label>API-Schlüssel<small>${ai.hasKey ? esc('hinterlegt, ' + src) : 'noch nicht hinterlegt'}</small></label>
           <input class="search" type="password" data-ai-field="apiKey" placeholder="${ai.hasKey ? '•••••••• (zum Ändern neu eingeben)' : 'Schlüssel einfügen'}" autocomplete="off">`}
    </div>
    <div class="row" style="margin-top:14px">
      <button class="btn" data-action="ai-save">KI-Einstellungen speichern</button>
      ${ai.hasKey && ai.keySource === 'benutzer' ? '<button class="btn btn-secondary" data-action="ai-clear-key">Schlüssel löschen</button>' : ''}
    </div>
  </div>`;
}

async function loadAi() {
  try {
    state.ai = await api.aiGetConfig();
  } catch {
    state.ai = null;
  }
}

// ------------------------------------------------------------ Aktionen

async function openFolder(folder) {
  const scan = await busy('Projektordner wird durchsucht …', () => api.scanProject(folder));
  if (!scan) return;
  state.scan = scan;
  state.selection = { ...scan.selection };
  await loadAi();
  state.snap = null;
  state.fromOriginal = false;
  state.init.settings.letzteProjekte = [folder, ...(state.init.settings.letzteProjekte || []).filter((f) => f !== folder)];
  state.view = 'projekt';
  render();
}

async function runAnalysis() {
  const snap = await busy('Prüfung läuft: Vergleich, Rechtschreibung, Plausibilität …', () =>
    api.runAnalysis({ ...state.selection, autoCorrect: state.autoCorrect, fromOriginal: state.fromOriginal, name: state.scan && state.scan.name })
  );
  if (!snap) return;
  state.snap = snap;
  state.fromOriginal = false;
  state.selectedKey = null;
  state.filter = 'abweichungen';
  state.view = 'vergleich';
  const fixes = snap.autoFixes.length;
  toast(`Prüfung abgeschlossen${fixes ? ` · ${fixes} Tippfehler automatisch korrigiert` : ''}`);
  render();
}

function gotoPos(posId) {
  const row = state.snap.rows.find((r) => r.neu && r.neu.id === posId);
  if (!row) return;
  state.view = 'vergleich';
  state.filter = 'alle';
  state.search = '';
  state.selectedKey = row.key;
  state.confirmDelete = false;
  render();
}

function collectEdits() {
  const fields = {};
  document.querySelectorAll('.editor [data-field]').forEach((el) => {
    fields[el.dataset.field] = el.value;
  });
  return fields;
}

async function savePosition(id) {
  const fields = collectEdits();
  const key = state.selectedKey;
  const snap = await mutate('Speichern …', () => api.updatePosition(id, fields), 'Position gespeichert');
  if (snap) {
    const row = snap.rows.find((r) => r.neu && r.neu.id === id);
    state.selectedKey = row ? row.key : key;
    render();
  }
}

document.addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-view]');
  if (nav && !nav.disabled) {
    state.view = nav.dataset.view;
    state.confirmDelete = false;
    return render();
  }
  const go = e.target.closest('[data-goto]');
  if (go) {
    state.view = go.dataset.goto;
    if (go.dataset.filter) state.filter = go.dataset.filter;
    return render();
  }
  const chip = e.target.closest('[data-filter-chip]');
  if (chip) {
    state.filter = chip.dataset.filterChip;
    state.selectedKey = null;
    return render();
  }
  const rowEl = e.target.closest('[data-select-row]');
  if (rowEl) {
    state.selectedKey = rowEl.dataset.selectRow;
    state.confirmDelete = false;
    return render();
  }
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.disabled) return;
  const d = btn.dataset;
  switch (d.action) {
    case 'pick-folder': {
      const f = await api.pickFolder('Projektordner wählen');
      if (f) openFolder(f);
      break;
    }
    case 'open-recent':
      openFolder(d.path);
      break;
    case 'pick-file': {
      const f = await api.pickFile(d.kind === 'report' ? 'report' : 'lv');
      if (f) {
        state.selection[d.kind] = f;
        render();
      }
      break;
    }
    case 'run':
      runAnalysis();
      break;
    case 'save-pos':
      savePosition(d.id);
      break;
    case 'delete-pos':
      if (!state.confirmDelete) {
        state.confirmDelete = true;
        render();
        break;
      }
      state.confirmDelete = false;
      await mutate('Löschen …', () => api.deletePosition(d.id), 'Position gelöscht');
      break;
    case 'apply-std':
      await mutate('Übernehmen …', () => api.applyStandard(d.id, d.std), 'Standardtext übernommen');
      break;
    case 'adopt': {
      const snap = await mutate('Übernehmen …', () => api.adoptStandard(d.std), 'Position ins neue LV übernommen');
      if (snap) {
        const std = state.snap.rows.find((r) => r.std && r.std.id === d.std && r.neu);
        if (std) state.selectedKey = std.key;
        render();
      }
      break;
    }
    case 'spell-apply':
      await mutate('Korrigieren …', () => api.applySpelling(d.issue, d.repl), `Korrigiert: ${d.repl}`);
      break;
    case 'spell-ignore':
      await mutate('…', () => api.ignoreWord(d.word), `„${d.word}“ wird in diesem Projekt ignoriert`);
      break;
    case 'spell-learn': {
      const snap = await mutate('…', () => api.learnWord(d.word), `„${d.word}“ ins Wörterbuch aufgenommen`);
      if (snap) state.init.settings.woerterbuch = [...new Set([...(state.init.settings.woerterbuch || []), d.word])];
      break;
    }
    case 'undo-auto':
      await mutate('…', () => api.undoAutoFix(d.id), 'Korrektur rückgängig gemacht');
      break;
    case 'goto-pos':
      gotoPos(d.pos);
      break;
    case 'show-file':
      api.showInFolder(d.path);
      break;
    case 'save-as': {
      const p = await busy('Exportieren …', () => api.saveAs());
      if (p) toast(`Exportiert: ${p}`);
      break;
    }
    case 'export-pdf': {
      const p = await busy('PDF-Bericht wird erstellt …', () => api.exportPdf({ projectName: state.scan ? state.scan.name : '' }));
      if (p) toast(`PDF gespeichert: ${p}`);
      break;
    }
    case 'ai-run':
      await mutate('KI-Prüfung läuft …', () => api.aiRun(), 'KI-Prüfung abgeschlossen');
      break;
    case 'ai-save': {
      const patch = {};
      document.querySelectorAll('[data-ai-field]').forEach((el) => {
        if (el.dataset.aiField === 'apiKey' && !el.value) return;
        patch[el.dataset.aiField] = el.value.trim();
      });
      const ok = await busy('Speichern …', () => api.aiSaveConfig(patch));
      if (ok) {
        await loadAi();
        toast('KI-Einstellungen gespeichert');
        render();
      }
      break;
    }
    case 'ai-clear-key': {
      const ok = await busy('…', () => api.aiSaveConfig({ provider: state.ai.provider, apiKey: '' }));
      if (ok) {
        await loadAi();
        toast('Schlüssel gelöscht');
        render();
      }
      break;
    }
    case 'pick-std-folder': {
      const f = await api.pickFolder('Standard-LV-Ordner wählen');
      if (f) {
        state.init.settings = await api.saveSettings({ standardOrdner: f });
        render();
      }
      break;
    }
    case 'clear-std-folder':
      state.init.settings = await api.saveSettings({ standardOrdner: '' });
      render();
      break;
    default:
      break;
  }
});

document.addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-select]');
  if (sel) {
    state.selection[sel.dataset.select] = sel.value || null;
    return render();
  }
  const tg = e.target.closest('[data-toggle]');
  if (tg) {
    state[tg.dataset.toggle] = tg.checked;
    return;
  }
  if (e.target.matches('[data-ai-field="provider"]')) {
    await api.aiSaveConfig({ provider: e.target.value, model: '' });
    await loadAi();
    return render();
  }
  if (e.target.matches('[data-ai-project]')) {
    const v = await busy('…', () => api.aiSetProject(e.target.checked));
    if (v !== undefined) state.ai.projectEnabled = v;
    if (v) toast('KI-Prüfung läuft ab jetzt bei jedem Prüfungsstart dieses Projekts');
    return;
  }
  const setting = e.target.closest('[data-setting]');
  if (setting) {
    state.init.settings = await api.saveSettings({ [setting.dataset.setting]: setting.checked });
    state.autoCorrect = state.init.settings.autoKorrektur;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.matches('[data-search]')) {
    state.search = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      const caret = e.target.selectionStart;
      render();
      const inp = document.querySelector('[data-search]');
      inp.focus();
      inp.setSelectionRange(caret, caret);
    }, 200);
  }
  if (e.target.matches('.editor [data-field]')) e.target.classList.add('changed');
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    const b = document.querySelector('[data-action="save-pos"]');
    if (b) {
      e.preventDefault();
      savePosition(b.dataset.id);
    }
  }
  // Pfeiltasten in der Liste
  if (state.view === 'vergleich' && ['ArrowDown', 'ArrowUp'].includes(e.key) && !e.target.matches('input, textarea, select')) {
    e.preventDefault();
    const rows = filteredRows();
    const idx = rows.findIndex((r) => r.key === state.selectedKey);
    const next = rows[Math.min(rows.length - 1, Math.max(0, idx + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) {
      state.selectedKey = next.key;
      state.confirmDelete = false;
      render();
    }
  }
});

// ------------------------------------------------------------ Start

(async function start() {
  state.init = await api.init();
  $('#theme-override').textContent = state.init.themeCss;
  if (state.init.logo) {
    $('#logo').src = state.init.logo;
    $('#logo').hidden = false;
    $('#logo-placeholder').hidden = true;
  }
  $('#version').textContent = `Version ${state.init.version}`;
  state.autoCorrect = state.init.settings.autoKorrektur !== false;
  await loadAi();
  render();
})();

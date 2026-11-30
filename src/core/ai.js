'use strict';

/**
 * Optionale KI-Plausibilitätsprüfung technischer Bericht ↔ LV.
 *
 * Die lokale, regelbasierte Prüfung (plausibility.js) läuft immer. Die
 * KI-Prüfung ist eine Zusatzfunktion, die pro Projekt eingeschaltet wird und
 * Bericht und LV-Texte an den gewählten Anbieter sendet:
 *
 *   mistral  Mistral AI (EU-Server, Standard)
 *   claude   Anthropic Claude
 *   ollama   lokales Modell über Ollama (Daten verlassen den Rechner nicht)
 */

const PROVIDERS = {
  mistral: { label: 'Mistral AI (EU)', defaultModel: 'mistral-large-latest', needsKey: true },
  claude: { label: 'Anthropic Claude', defaultModel: 'claude-opus-5-5', needsKey: true },
  ollama: { label: 'Ollama (lokal)', defaultModel: 'llama3.1', needsKey: false, defaultUrl: 'http://localhost:11434' },
};

// Größere Eingaben werden nicht still gekürzt, sondern abgelehnt.
const MAX_INPUT_CHARS = 400000;

const SYSTEM_PROMPT = `Du bist erfahrene/r Fachplaner/in für Kälte-, Klima- und Wärmepumpentechnik in Österreich und Deutschland und prüfst Ausschreibungen.
Du bekommst einen technischen Bericht und das zugehörige Leistungsverzeichnis (LV) mit Ordnungszahlen (OZ).
Prüfe, ob das LV zum Bericht passt. Achte besonders auf:
- abweichende technische Werte (Leistungen, Temperaturen, Drücke, Volumenströme, Schallpegel, Füllmengen, Kältemittel)
- im Bericht beschriebene Anlagenteile oder Leistungen, für die keine LV-Position existiert
- LV-Positionen, die im Bericht keine Grundlage haben oder ihm widersprechen
- abweichende Stückzahlen und Mengen
- fachliche Unstimmigkeiten (z. B. Kältemittel und Sicherheitstechnik passen nicht zusammen, fehlende Nebenleistungen nach EN 378)
Melde nur konkrete, belegbare Auffälligkeiten, keine allgemeinen Ratschläge. Zitiere die Fundstelle im Bericht wörtlich und kurz.
Antworte ausschließlich auf Deutsch.`;

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['fehler', 'warnung', 'hinweis'] },
          category: { type: 'string' },
          title: { type: 'string' },
          detail: { type: 'string' },
          reportExcerpt: { type: 'string' },
          oz: { type: 'array', items: { type: 'string' } },
        },
        required: ['severity', 'category', 'title', 'detail', 'reportExcerpt', 'oz'],
        additionalProperties: false,
      },
    },
  },
  required: ['findings'],
  additionalProperties: false,
};

const JSON_INSTRUCTION = `Gib das Ergebnis als JSON-Objekt in genau dieser Form zurück, ohne weiteren Text:
{"findings":[{"severity":"fehler|warnung|hinweis","category":"Kurzbegriff, z. B. Kennwerte","title":"Ein Satz, was nicht passt","detail":"Erläuterung","reportExcerpt":"wörtliches Zitat aus dem Bericht oder leer","oz":["betroffene OZ"]}]}
Wenn alles passt: {"findings":[]}`;

function lvAsText(positions) {
  return positions
    .map((p) => {
      const qty = p.menge == null ? '' : ` | Menge: ${p.menge} ${p.einheit || ''}`.trimEnd();
      return `[OZ ${p.oz}] ${p.kurztext}${qty}\n${p.langtext || ''}`.trim();
    })
    .join('\n\n');
}

function buildUserPrompt(reportText, positions) {
  return `<technischer_bericht>\n${reportText}\n</technischer_bericht>\n\n<leistungsverzeichnis>\n${lvAsText(positions)}\n</leistungsverzeichnis>`;
}

/** JSON aus einer Modellantwort holen (auch wenn sie in ```json … ``` steht). */
function parseJson(text) {
  const t = String(text || '').trim();
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Die KI-Antwort enthielt kein gültiges JSON.');
  }
}

// ------------------------------------------------------------ Anbieter

async function callMistral({ apiKey, model, fetchImpl }, system, user) {
  const res = await fetchImpl('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: `${system}\n\n${JSON_INSTRUCTION}` },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) throw new Error('Mistral: API-Schlüssel ungültig.');
    if (res.status === 429) throw new Error('Mistral: Anfragelimit erreicht, bitte später erneut versuchen.');
    throw new Error(`Mistral: Fehler ${res.status} ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return parseJson(data.choices?.[0]?.message?.content);
}

async function callOllama({ baseUrl, model, fetchImpl }, system, user) {
  const url = `${(baseUrl || PROVIDERS.ollama.defaultUrl).replace(/\/$/, '')}/api/chat`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: RESULT_SCHEMA,
        options: { temperature: 0.1, num_ctx: 32768 },
        messages: [
          { role: 'system', content: `${system}\n\n${JSON_INSTRUCTION}` },
          { role: 'user', content: user },
        ],
      }),
    });
  } catch {
    throw new Error(`Ollama ist unter ${baseUrl || PROVIDERS.ollama.defaultUrl} nicht erreichbar. Läuft Ollama?`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 404) throw new Error(`Ollama: Modell „${model}“ nicht gefunden. Bitte mit „ollama pull ${model}“ laden.`);
    throw new Error(`Ollama: Fehler ${res.status} ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return parseJson(data.message?.content);
}

async function callClaude({ apiKey, model, anthropic }, system, user) {
  const Anthropic = anthropic || require('@anthropic-ai/sdk');
  const Client = Anthropic.default || Anthropic;
  const client = new Client({ apiKey });
  const params = {
    model,
    max_tokens: 16000,
    system,
    output_config: {
      effort: 'high',
      format: { type: 'json_schema', schema: RESULT_SCHEMA },
    },
    messages: [{ role: 'user', content: user }],
  };
  let response;
  try {
    response = await client.beta.messages.create({
      ...params,
      // bei einer Ablehnung durch die Sicherheitsfilter automatisch auf ein Ausweichmodell wechseln
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (err) {
    if (err instanceof Client.AuthenticationError) throw new Error('Claude: API-Schlüssel ungültig.');
    if (err instanceof Client.RateLimitError) throw new Error('Claude: Anfragelimit erreicht, bitte später erneut versuchen.');
    if (err instanceof Client.APIError) throw new Error(`Claude: Fehler ${err.status ?? ''} ${err.message}`.trim());
    throw new Error(`Claude ist nicht erreichbar: ${err.message}`);
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude hat die Anfrage abgelehnt.');
  if (response.stop_reason === 'max_tokens') throw new Error('Claude: Antwort zu lang und abgeschnitten.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return parseJson(text);
}

/**
 * KI-Prüfung ausführen.
 * @param {object} cfg { provider, apiKey, model, baseUrl, fetchImpl?, anthropic? }
 * @param {string} reportText
 * @param {Array} positions Positionen des neuen LV
 * @returns {Promise<Array>} Befunde im Format der lokalen Plausibilitätsprüfung
 */
async function runAiCheck(cfg, reportText, positions) {
  const provider = PROVIDERS[cfg.provider] ? cfg.provider : 'mistral';
  const info = PROVIDERS[provider];
  if (info.needsKey && !cfg.apiKey) throw new Error(`Für ${info.label} ist kein API-Schlüssel hinterlegt (Einstellungen → KI-Prüfung).`);
  if (!reportText) throw new Error('Kein technischer Bericht ausgewählt.');
  const user = buildUserPrompt(reportText, positions);
  if (user.length > MAX_INPUT_CHARS) {
    throw new Error(`Bericht und LV sind zusammen zu groß für eine KI-Anfrage (${Math.round(user.length / 1000)} Tsd. Zeichen, max. ${MAX_INPUT_CHARS / 1000} Tsd.).`);
  }
  const call = { mistral: callMistral, claude: callClaude, ollama: callOllama }[provider];
  const result = await call(
    { ...cfg, model: cfg.model || info.defaultModel, fetchImpl: cfg.fetchImpl || globalThis.fetch },
    SYSTEM_PROMPT,
    user
  );
  const findings = Array.isArray(result && result.findings) ? result.findings : [];
  const byOz = new Map();
  for (const p of positions) byOz.set(String(p.oz).replace(/\s/g, ''), p.id);
  return findings.map((f, i) => ({
    id: `ki${i + 1}`,
    source: 'ki',
    severity: ['fehler', 'warnung', 'hinweis'].includes(f.severity) ? f.severity : 'hinweis',
    category: `KI · ${String(f.category || 'Allgemein').slice(0, 60)}`,
    title: String(f.title || '').slice(0, 300),
    detail: String(f.detail || '').slice(0, 1500),
    reportExcerpt: String(f.reportExcerpt || '').slice(0, 500),
    posIds: (Array.isArray(f.oz) ? f.oz : [])
      .map((oz) => byOz.get(String(oz).replace(/^(OZ|Pos\.?)\s*/i, '').replace(/\s/g, '')))
      .filter(Boolean),
  }));
}

module.exports = { runAiCheck, PROVIDERS, buildUserPrompt, parseJson, RESULT_SCHEMA };

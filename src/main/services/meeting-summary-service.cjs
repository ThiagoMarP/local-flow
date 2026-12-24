// Meeting summary. Reads the labeled transcript ([Você]/[Chamada]) and asks the
// local Ollama for structured minutes in Markdown (overview, topics, decisions,
// action items, open questions). Kept apart from revision-service.cjs, which is
// forbidden to summarize.
//
// The output is Markdown rather than JSON: for minutes with checkboxes and
// owners, letting the model format is more natural and faithful than building
// them from a JSON object.

const http = require("node:http");
const https = require("node:https");
const {
  normalizeEndpoint,
  normalizeModel,
} = require("./revision-service.cjs");

const DEFAULT_ENDPOINT = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "qwen2.5:3b";
const DEFAULT_TIMEOUT_MS = 45000;
// "auto" uses the best of these that is installed, best first.
const AUTO_MODEL = "auto";
const PREFERRED_MODELS = ["qwen3.5:9b", "qwen3.5:4b", DEFAULT_MODEL];
const LIST_TIMEOUT_MS = 5000;

// Summaries run in the background on a small local model, often on the CPU.
// Up to about 25 minutes of speech goes in one request. A longer meeting is
// summarized in parts and the notes are merged: a single request would need a
// context the model handles badly and, past ~90 minutes, silently lost the
// beginning. pt-BR runs ~3 chars per token; estimating low only makes the
// context a bit larger.
const PART_CHARS = 24000;
const CHARS_PER_TOKEN = 3;
const PROMPT_AND_OUTPUT_TOKENS = 2500;
const MIN_CONTEXT = 8192;
// Every request of a long meeting uses this one, so Ollama does not reload the
// model between parts.
const MAX_CONTEXT = 12288;
const BASE_TIMEOUT_MS = 180000;
const TIMEOUT_PER_TOKEN_MS = 60;
const MAX_TIMEOUT_MS = 15 * 60 * 1000;
const NOTES_TOKENS = 700;
const MAX_NOTES_CHARS = 5000;

function summaryBudget(text) {
  const tokens = Math.ceil(String(text || "").length / CHARS_PER_TOKEN);
  const needed = Math.ceil((tokens + PROMPT_AND_OUTPUT_TOKENS) / 1024) * 1024;
  return {
    numCtx: Math.max(MIN_CONTEXT, Math.min(MAX_CONTEXT, needed)),
    timeoutMs: Math.min(MAX_TIMEOUT_MS, BASE_TIMEOUT_MS + tokens * TIMEOUT_PER_TOKEN_MS),
  };
}

// Node's fetch gives up when the response headers take more than 300 s, and
// Ollama sends them only when it finishes. A plain request has no such limit;
// the AbortSignal is the only clock.
function localFetch(url, { method = "GET", headers, body, signal } = {}) {
  const transport = String(url).startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method,
      agent: false,
      signal,
      headers: { ...headers, "content-length": Buffer.byteLength(body || "") },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode,
        json: async () => JSON.parse(Buffer.concat(chunks).toString("utf8")),
      }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

// Split between turns. A single turn longer than a part (meetings saved before
// turns were capped) is split between words, keeping its speaker label.
function splitTranscript(text, limit = PART_CHARS) {
  const pieces = [];
  for (const line of String(text).split("\n")) {
    const label = line.match(/^\[[^\]]+\]\s*/)?.[0] || "";
    let rest = line;
    while (rest.length > limit) {
      const space = rest.lastIndexOf(" ", limit);
      const at = space > limit / 2 ? space : limit;
      pieces.push(rest.slice(0, at));
      rest = label + rest.slice(at).trimStart();
    }
    pieces.push(rest);
  }
  return groupByLength(pieces, limit, "\n");
}

function groupByLength(pieces, limit, separator) {
  const groups = [];
  let current = null;
  for (const piece of pieces) {
    if (current !== null && current.length + separator.length + piece.length <= limit) {
      current += separator + piece;
    } else {
      if (current !== null) groups.push(current);
      current = piece;
    }
  }
  if (current !== null) groups.push(current);
  return groups;
}

const SYSTEM_PROMPT = [
  "Você é um assistente executivo sênior especializado em analisar transcrições de reuniões e extrair informações acionáveis de forma clara e objetiva.",
  "A transcrição vem com falas rotuladas: [Você] é o usuário; [Chamada] são as outras pessoas da conversa.",
  "Leia a transcrição e gere uma ata estruturada, ignorando conversas informais, interrupções, palavras de preenchimento e assuntos fora do escopo.",
  "Gere a ata ESTRITAMENTE neste formato Markdown:",
  "",
  "# [assunto principal desta reunião, em até 6 palavras]",
  "",
  "## Resumo Executivo",
  "[parágrafo conciso, no máximo 4 linhas, com o objetivo principal e o resultado geral]",
  "",
  "## Principais Tópicos Discutidos",
  "* [Tópico]: [contexto, agrupando falas fragmentadas em conceitos completos]",
  "",
  "## Decisões Tomadas",
  "* [decisão final ou consenso]",
  "",
  "## Próximos Passos (Action Items)",
  "* [ ] [Ação]. Responsável: [Você, Chamada ou o nome citado; se não estiver claro, A definir]. Prazo: [se houver]",
  "",
  "## Questões em Aberto / Bloqueios",
  "* [dúvida não resolvida ou problema que trava o progresso]",
  "",
  "REGRAS ESTRITAS:",
  "1. NÃO invente informações (zero alucinação). Baseie-se APENAS no texto fornecido.",
  "2. Se uma seção não tiver conteúdo correspondente, mantenha o título e escreva: Não aplicável para esta reunião.",
  "3. Em Decisões, se nada foi decidido, escreva: Nenhuma decisão formal foi registrada nesta sessão.",
  "4. A gravação pode continuar depois que a reunião acaba. Ignore o que vier depois da despedida e não tiver relação com a reunião, como um vídeo ou outra conversa.",
  "5. Em cada próximo passo, o responsável é quem disse que vai fazer. Se [Chamada] disse 'eu te mando', é da Chamada; se [Você] disse 'eu vou ver', é de Você.",
  "6. Tom profissional e direto. Responda SOMENTE com a ata em Markdown, sem nenhum comentário antes ou depois.",
].join("\n");

const NOTES_PROMPT = [
  "Você toma notas de uma reunião longa, dividida em partes.",
  "As falas vêm rotuladas: [Você] é o usuário; [Chamada] são as outras pessoas da conversa.",
  "Escreva notas curtas SOMENTE desta parte, neste formato Markdown:",
  "## Tópicos",
  "* [assunto e o que foi dito de importante]",
  "## Decisões",
  "* [decisão]",
  "## Ações",
  "* [ação, responsável e prazo, se citados]",
  "## Em aberto",
  "* [dúvida ou problema sem solução]",
  "Omita as seções sem conteúdo. Baseie-se APENAS no texto fornecido e não invente nada.",
  "Responda SOMENTE com as notas, em português, sem comentário antes ou depois.",
].join("\n");

const MERGE_INSTRUCTIONS =
  "As notas abaixo cobrem partes seguidas da mesma reunião, na ordem em que aconteceram. " +
  "Junte tudo sem repetir itens. Se uma decisão mudou numa parte posterior, vale a mais recente.";

function normalizeText(value) {
  return String(value || "").trim();
}

// Clean the model's answer: drop a code fence around everything and any
// preamble before the first heading.
function cleanMarkdown(value) {
  let text = normalizeText(value);
  if (!text) return "";
  const fenced = text.match(/^```(?:markdown|md)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) text = fenced[1].trim();
  const headingAt = text.search(/^#{1,3}\s/m);
  if (headingAt > 0) text = text.slice(headingAt).trim();
  return text;
}

const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "EADDRNOTAVAIL"]);
const RESPONSE_TIMEOUT_CODES = new Set(["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

function errorReason(error) {
  const code = error?.cause?.code || error?.code;
  if (error?.name === "AbortError" || RESPONSE_TIMEOUT_CODES.has(code)) return "timeout";
  if (UNREACHABLE_CODES.has(code) || error instanceof TypeError) return "ollama-unavailable";
  return "summary-error";
}

// The next request would fail the same way, so stop instead of trying on.
function isFatal(reason) {
  return reason === "ollama-unavailable" || String(reason).startsWith("ollama-http-");
}

function joinNumbers(numbers) {
  return numbers.length > 1
    ? `${numbers.slice(0, -1).join(", ")} e ${numbers.at(-1)}`
    : String(numbers[0]);
}

function skippedNote(skipped, total) {
  return skipped.length > 1
    ? `Observação: as partes ${joinNumbers(skipped)} de ${total} da reunião não entraram neste resumo.`
    : `Observação: a parte ${skipped[0]} de ${total} da reunião não entrou neste resumo.`;
}

class MeetingSummaryService {
  constructor({
    fetchImpl = localFetch,
    endpoint = DEFAULT_ENDPOINT,
    defaultModel = DEFAULT_MODEL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new Error("Uma implementação de fetch é obrigatória.");
    }
    this.fetch = fetchImpl;
    this.endpoint = normalizeEndpoint(endpoint);
    this.defaultModel = normalizeModel(defaultModel);
    this.timeoutMs = Math.max(1000, Math.min(MAX_TIMEOUT_MS, timeoutMs));
  }

  fallback(reason, model, startedAt) {
    return {
      applied: false,
      fallback: true,
      reason,
      markdown: null,
      model,
      elapsedMs: Date.now() - startedAt,
    };
  }

  // Best first. With no answer from Ollama the summary itself will say what is
  // wrong.
  async autoModels() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
    try {
      const response = await this.fetch(`${this.endpoint}/api/tags`, { signal: controller.signal });
      const installed = ((await response.json())?.models || []).map((item) => item?.name);
      const preferred = PREFERRED_MODELS.filter((model) => installed.includes(model));
      return preferred.length ? preferred : [normalizeModel(installed[0], this.defaultModel)];
    } catch {
      return [this.defaultModel];
    } finally {
      clearTimeout(timer);
    }
  }

  // One request to Ollama: { text } or { reason }.
  async ask({ model, system, prompt, budget, timeoutMs, numPredict }) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(MAX_TIMEOUT_MS, Math.max(1000, timeoutMs, budget.timeoutMs)),
    );
    try {
      const response = await this.fetch(`${this.endpoint}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          system,
          prompt,
          stream: false,
          keep_alive: "5m",
          // Thinking models (Qwen3.5) would reason first and take far longer.
          think: false,
          options: {
            temperature: 0.2,
            top_p: 0.9,
            num_ctx: budget.numCtx,
            ...(numPredict ? { num_predict: numPredict } : {}),
          },
        }),
      });
      if (!response.ok) return { reason: `ollama-http-${response.status}` };
      const payload = await response.json();
      return { text: cleanMarkdown(payload?.response) };
    } catch (error) {
      return { reason: controller.signal.aborted ? "timeout" : errorReason(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  async askForSummary(request) {
    const answer = await this.ask({ ...request, system: SYSTEM_PROMPT });
    if (answer.reason) return answer;
    return /^#{1,3}\s/m.test(answer.text) ? answer : { reason: "invalid-response" };
  }

  // Notes for one part. An empty or broken answer is worth one more try; a
  // timeout is not, it would only double the wait.
  async askForNotes(request) {
    let answer;
    for (let attempt = 0; attempt < 2; attempt++) {
      answer = await this.ask({ ...request, system: NOTES_PROMPT, numPredict: NOTES_TOKENS });
      if (answer.text) return { text: answer.text.slice(0, MAX_NOTES_CHARS) };
      answer = { reason: answer.reason || "invalid-response" };
      if (isFatal(answer.reason) || answer.reason === "timeout") break;
    }
    return answer;
  }

  async summarize(transcript, options = {}) {
    if (options.model !== AUTO_MODEL || !normalizeText(transcript)) {
      return this.summarizeWith(transcript, options);
    }
    let summary;
    for (const model of await this.autoModels()) {
      summary = await this.summarizeWith(transcript, { ...options, model });
      // Too slow for this computer: a smaller model still gives a summary.
      if (summary.reason !== "timeout") break;
    }
    return summary;
  }

  async summarizeWith(
    transcript,
    { model = this.defaultModel, timeoutMs = this.timeoutMs, onProgress = () => {} } = {},
  ) {
    const startedAt = Date.now();
    const text = normalizeText(transcript);
    const normalizedModel = normalizeModel(model, this.defaultModel);
    if (!text) return this.fallback("empty-input", normalizedModel, startedAt);

    const request = { model: normalizedModel, timeoutMs };
    const sections = splitTranscript(text);
    let answer;
    const skipped = [];
    if (sections.length === 1) {
      onProgress({ part: 1, parts: 1 });
      answer = await this.askForSummary({
        ...request,
        prompt: `Transcrição da reunião:\n<transcricao>\n${text}\n</transcricao>`,
        budget: summaryBudget(text),
      });
    } else {
      // One step per part plus the final merge.
      let parts = sections.length + 1;
      let part = 0;
      const budgetFor = (content) => ({ ...summaryBudget(content), numCtx: MAX_CONTEXT });
      let notes = [];
      let failedInARow = 0;
      for (const [index, section] of sections.entries()) {
        onProgress({ part: ++part, parts });
        const result = await this.askForNotes({
          ...request,
          prompt: `Parte ${index + 1} de ${sections.length} da transcrição:\n<transcricao>\n${section}\n</transcricao>`,
          budget: budgetFor(section),
        });
        if (result.text) {
          failedInARow = 0;
          notes.push(`Parte ${index + 1}:\n${result.text}`);
          continue;
        }
        skipped.push(index + 1);
        failedInARow += 1;
        // Two failures in a row mean the model cannot do this, not bad luck.
        if (isFatal(result.reason) || failedInARow === 2 || (!notes.length && index === sections.length - 1)) {
          return this.fallback(result.reason, normalizedModel, startedAt);
        }
      }
      // Very long meetings: condense the notes until they fit one request.
      let groups = groupByLength(notes, PART_CHARS, "\n\n");
      while (groups.length > 1) {
        parts += groups.length;
        notes = [];
        for (const group of groups) {
          onProgress({ part: ++part, parts });
          const result = await this.askForNotes({
            ...request,
            prompt: `${MERGE_INSTRUCTIONS}\n<notas>\n${group}\n</notas>`,
            budget: budgetFor(group),
          });
          if (!result.text) return this.fallback(result.reason, normalizedModel, startedAt);
          notes.push(result.text);
        }
        groups = groupByLength(notes, PART_CHARS, "\n\n");
      }
      onProgress({ part: ++part, parts });
      const merge = {
        ...request,
        prompt: `${MERGE_INSTRUCTIONS}\n<notas>\n${groups[0]}\n</notas>`,
        budget: budgetFor(groups[0]),
      };
      answer = await this.askForSummary(merge);
      // All the notes are ready by now: one bad answer should not waste them.
      if (answer.reason === "invalid-response") answer = await this.askForSummary(merge);
    }
    if (answer.reason) return this.fallback(answer.reason, normalizedModel, startedAt);
    return {
      applied: true,
      fallback: false,
      reason: null,
      // The user must know when a stretch of the meeting is not in the summary.
      markdown: skipped.length
        ? `${answer.text}\n\n${skippedNote(skipped, sections.length)}`
        : answer.text,
      model: normalizedModel,
      elapsedMs: Date.now() - startedAt,
    };
  }
}

module.exports = {
  AUTO_MODEL,
  DEFAULT_ENDPOINT,
  DEFAULT_MODEL,
  DEFAULT_TIMEOUT_MS,
  MeetingSummaryService,
  PART_CHARS,
  cleanMarkdown,
  splitTranscript,
  summaryBudget,
};

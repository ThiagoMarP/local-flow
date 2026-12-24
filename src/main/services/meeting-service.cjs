// Meeting transcription (Fase B). Takes the two captured streams — microphone
// ("Você") and system loopback ("Chamada") — transcribes each with per-segment
// timestamps, then interleaves the segments by time into a single labeled
// transcript. The interleaving is pure and deterministic so it can be unit
// tested without invoking whisper.

const DEFAULT_LABELS = Object.freeze({ mic: "Você", system: "Chamada" });
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { MAX_CHUNK_BYTES, chunkName, validChunk } = require("./meeting-capture-store.cjs");
const { withFileRetry } = require("./meeting-files.cjs");
const { PersonalizationService, normalizeReplacements } = require("./personalization-service.cjs");
const { correctVocabulary } = require("./vocabulary-corrector.cjs");

// Twelve 10-second capture blocks per inference keeps each Whisper input near
// two minutes while keeping capture memory and restart loss much smaller.
const INFERENCE_WINDOW_CHUNKS = 12;
// Nominal length of a capture block, used to keep the timeline when a damaged
// block no longer says how long it was.
const CHUNK_SECONDS = 10;
const PCM_BYTES_PER_SECOND = 32000;

// A long monologue (or a "só sistema" recording) would otherwise be one single
// turn stamped 0:00. Start a new one after a pause or about every minute.
const TURN_PAUSE_MS = 5000;
const MAX_TURN_MS = 60000;

function wavFromParts(parts) {
  const bytes = parts.reduce((sum, part) => sum + part.length, 0);
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(bytes, 40);
  let offset = 44;
  for (const part of parts) {
    part.copy(wav, offset);
    offset += part.length;
  }
  return wav;
}

// One channel of one block. An unreadable file (after a power cut it can be
// missing, truncated or filled with zeros) must not cost the rest of the
// meeting: it is reported and read as silence.
async function readChannel(file, readFileImpl) {
  let wav;
  try {
    wav = await withFileRetry(() => readFileImpl(file));
  } catch {
    return { pcm: Buffer.alloc(0), seconds: 0, damaged: true };
  }
  try {
    return { seconds: validChunk(wav), pcm: wav.subarray(44), damaged: false };
  } catch {
    // Header only: that channel had no audio in this block, nothing was lost.
    return { pcm: Buffer.alloc(0), seconds: 0, damaged: wav.length !== 44 };
  }
}

async function readWindow({ dir, start, end, readFileImpl = readFile }) {
  const data = [];
  const damaged = [];
  let micHasAudio = false;
  let systemHasAudio = false;
  let durationSeconds = 0;
  for (let index = start; index < end; index++) {
    const chunkDir = path.join(dir, "chunks", chunkName(index));
    const [mic, system] = await Promise.all([
      readChannel(path.join(chunkDir, "mic.wav"), readFileImpl),
      readChannel(path.join(chunkDir, "system.wav"), readFileImpl),
    ]);
    let spanBytes = Math.max(mic.pcm.length, system.pcm.length);
    let spanSeconds = Math.max(mic.seconds, system.seconds);
    if (!spanBytes && (mic.damaged || system.damaged)) {
      spanBytes = CHUNK_SECONDS * PCM_BYTES_PER_SECOND;
      spanSeconds = CHUNK_SECONDS;
    }
    if (spanBytes > MAX_CHUNK_BYTES) throw new Error("Bloco de reunião grande demais.");
    for (const [speaker, channel] of [["mic", mic], ["system", system]]) {
      if (channel.damaged) {
        damaged.push({ speaker, chunk: index, fromSeconds: durationSeconds, seconds: spanSeconds });
      }
    }
    durationSeconds += spanSeconds;
    micHasAudio ||= mic.seconds > 0;
    systemHasAudio ||= system.seconds > 0;
    data.push({ mic: mic.pcm, system: system.pcm, spanBytes });
  }
  const channel = (name, hasAudio) => wavFromParts(hasAudio
    ? data.flatMap((item) => [item[name], Buffer.alloc(item.spanBytes - item[name].length)])
    : []);
  return {
    micWav: channel("mic", micHasAudio),
    systemWav: channel("system", systemHasAudio),
    durationSeconds,
    damaged,
  };
}

// Flatten the per-speaker segment lists into a single list ordered by start
// time (ties broken by end time, then by speaker for stability).
function interleaveSegments(streams) {
  const tagged = [];
  for (const stream of streams) {
    for (const segment of stream.segments || []) {
      tagged.push({
        speaker: stream.speaker,
        from: Number(segment.from) || 0,
        to: Number(segment.to) || Number(segment.from) || 0,
        text: String(segment.text || "").trim(),
      });
    }
  }
  return tagged
    .filter((segment) => segment.text)
    .sort(
      (a, b) =>
        a.from - b.from ||
        a.to - b.to ||
        a.speaker.localeCompare(b.speaker),
    );
}

// Collapse consecutive segments with identical text within a single stream —
// whisper's repetition loop on non-speech audio (a video on the loopback)
// echoes the same phrase many times in a row. Done per stream, before
// interleaving, so a turn from the other speaker between repeats doesn't hide
// them.
function collapseConsecutive(segments) {
  const collapsed = [];
  for (const segment of segments || []) {
    const previous = collapsed[collapsed.length - 1];
    if (
      previous &&
      previous.text === String(segment.text || "").trim() &&
      Number(segment.from) - Number(previous.to) <= 1500
    ) {
      previous.to = segment.to;
      continue;
    }
    collapsed.push({ ...segment, text: String(segment.text || "").trim() });
  }
  return collapsed;
}

// Build the final transcript. Consecutive segments from the same speaker are
// merged into a single turn so the output reads like a conversation, up to
// TURN_PAUSE_MS of silence or MAX_TURN_MS of speech.
function buildLabeledTranscript(streams, labels = DEFAULT_LABELS) {
  const ordered = interleaveSegments(streams);
  const turns = [];
  for (const segment of ordered) {
    const previous = turns[turns.length - 1];
    if (
      previous &&
      previous.speaker === segment.speaker &&
      segment.from - previous.to <= TURN_PAUSE_MS &&
      segment.from - previous.from < MAX_TURN_MS
    ) {
      // Skip identical consecutive repeats: the signature of Whisper's loop on
      // non-conversational audio, which echoes the same phrase many times.
      if (previous.lastText !== segment.text || segment.from - previous.to > 1500) {
        previous.text += ` ${segment.text}`;
        previous.lastText = segment.text;
      }
      previous.to = segment.to;
    } else {
      turns.push({
        speaker: segment.speaker,
        label: labels[segment.speaker] || segment.speaker,
        text: segment.text,
        lastText: segment.text,
        from: segment.from,
        to: segment.to,
      });
    }
  }
  return {
    segments: ordered,
    turns: turns.map(({ lastText, ...turn }) => turn),
    text: transcriptOf(turns),
  };
}

// The user's own replacements and the spelling of the personal dictionary, as in
// a dictation. On whole turns, so a term split between two segments is found.
function correctTurns(turns, { replacements = [], vocabulary = [] }) {
  const personalization = new PersonalizationService();
  const protectedTexts = normalizeReplacements(replacements).map((rule) => rule.to);
  return turns
    .map((turn) => {
      const { text } = personalization.applyReplacements(turn.text, replacements);
      return { ...turn, text: correctVocabulary(text, vocabulary, { protectedTexts }).text };
    })
    .filter((turn) => turn.text);
}

function transcriptOf(turns) {
  return turns.map((turn) => `[${turn.label}] ${turn.text}`).join("\n");
}

class MeetingService {
  constructor({
    transcribeWav,
    projectRoot,
    whisperCli,
    modelsDir,
    labels = DEFAULT_LABELS,
    readFileImpl = readFile,
  }) {
    if (typeof transcribeWav !== "function") {
      throw new Error("transcribeWav é obrigatório.");
    }
    this.transcribeWav = transcribeWav;
    this.projectRoot = projectRoot;
    this.whisperCli = whisperCli;
    this.modelsDir = modelsDir;
    this.labels = labels;
    this.readFileImpl = readFileImpl;
  }

  transcribeStream(wavBuffer, { profile, threads, vocabulary, timeoutMs, languageGuard }) {
    // Canal não capturado (modo "só mic"/"só sistema") vem como WAV vazio (só o
    // cabeçalho de 44 bytes). Pula o whisper e devolve sem segmentos.
    if (!wavBuffer || wavBuffer.length <= 44) {
      return Promise.resolve({ text: "", segments: [] });
    }
    return this.transcribeWav({
      projectRoot: this.projectRoot,
      whisperCli: this.whisperCli,
      modelsDir: this.modelsDir,
      wavBuffer,
      profile,
      threads,
      vocabulary,
      // Reunião precisa dos tempos por trecho e tolera um canal sem fala (só
      // você falou, ou só a chamada).
      withTimestamps: true,
      allowEmpty: true,
      // Quebra o loop de repetição do whisper em áudio não-conversacional
      // (o loopback costuma pegar vídeo/música).
      noContext: true,
      timeoutMs,
      ...(languageGuard ? { languageGuard } : {}),
    });
  }

  async run({
    micWav,
    systemWav,
    profile = "standard",
    threads,
    vocabulary = [],
    timeoutMs,
  }) {
    const startedAt = Date.now();
    // Os dois canais vão em paralelo, cada um com metade dos threads, para
    // aproveitar máquinas multi-core sem oversubscrição (em 24 núcleos, ~2x).
    const perStreamThreads = threads
      ? Math.max(1, Math.floor(threads / 2))
      : undefined;
    const options = { profile, threads: perStreamThreads, vocabulary, timeoutMs };
    const [mic, system] = await Promise.all([
      this.transcribeStream(micWav, options),
      this.transcribeStream(systemWav, { ...options, languageGuard: "foreign-script" }),
    ]);
    const labeled = buildLabeledTranscript(
      [
        { speaker: "mic", segments: collapseConsecutive(mic.segments) },
        { speaker: "system", segments: collapseConsecutive(system.segments) },
      ],
      this.labels,
    );
    return {
      transcript: labeled.text,
      turns: labeled.turns,
      segments: labeled.segments,
      mic: { text: mic.text, segments: mic.segments },
      system: { text: system.text, segments: system.segments },
      elapsedMs: Date.now() - startedAt,
    };
  }

  async runFromChunkFiles({
    dir,
    chunkCount,
    profile = "standard",
    threads,
    vocabulary = [],
    replacements = [],
    onProgress = () => {},
  }) {
    const startedAt = Date.now();
    const parts = Math.ceil(chunkCount / INFERENCE_WINDOW_CHUNKS);
    const streams = { mic: [], system: [] };
    const failures = [];
    const perStreamThreads = threads
      ? Math.max(1, Math.floor(threads / 2))
      : undefined;
    let offsetMs = 0;
    for (let start = 0; start < chunkCount; start += INFERENCE_WINDOW_CHUNKS) {
      const end = Math.min(start + INFERENCE_WINDOW_CHUNKS, chunkCount);
      onProgress({ part: start / INFERENCE_WINDOW_CHUNKS + 1, parts });
      const window = await readWindow({
        dir,
        start,
        end,
        readFileImpl: this.readFileImpl,
      });
      for (const { speaker, chunk, fromSeconds, seconds } of window.damaged) {
        failures.push({
          speaker,
          startChunk: chunk,
          endChunk: chunk + 1,
          fromMs: offsetMs + Math.round(fromSeconds * 1000),
          toMs: offsetMs + Math.round((fromSeconds + seconds) * 1000),
          reason: "Áudio ilegível no disco.",
        });
      }
      // Long inference windows need more than the dictation timeout.
      const timeoutMs = Math.max(120000, window.durationSeconds * 6000);
      // One channel can fail (for example on a noisy loopback) without losing
      // the other channel or the already completed inference windows.
      const options = { profile, threads: perStreamThreads, vocabulary, timeoutMs };
      const results = await Promise.allSettled([
        Promise.resolve().then(() => this.transcribeStream(window.micWav, options)),
        Promise.resolve().then(() => this.transcribeStream(window.systemWav, {
          ...options,
          languageGuard: "foreign-script",
        })),
      ]);
      for (const [index, speaker] of ["mic", "system"].entries()) {
        const result = results[index];
        if (result.status === "rejected") {
          failures.push({
            speaker,
            startChunk: start,
            endChunk: end,
            fromMs: offsetMs,
            toMs: offsetMs + Math.round(window.durationSeconds * 1000),
            reason: String(result.reason?.message || result.reason || "Falha na transcrição").slice(0, 240),
          });
          continue;
        }
        streams[speaker].push(...(result.value.segments || []).map((segment) => ({
          ...segment,
          from: segment.from + offsetMs,
          to: segment.to + offsetMs,
        })));
      }
      offsetMs += Math.round(window.durationSeconds * 1000);
    }
    const labeled = buildLabeledTranscript([
      { speaker: "mic", segments: collapseConsecutive(streams.mic) },
      { speaker: "system", segments: collapseConsecutive(streams.system) },
    ], this.labels);
    if (!labeled.segments.length) {
      const error = new Error("Nenhum trecho da reunião pôde ser transcrito.");
      error.failures = failures;
      throw error;
    }
    const turns = correctTurns(labeled.turns, { replacements, vocabulary });
    return { transcript: transcriptOf(turns), turns, segments: labeled.segments,
      elapsedMs: Date.now() - startedAt, durationSeconds: offsetMs / 1000,
      partial: failures.length > 0, failures };
  }
}

module.exports = {
  DEFAULT_LABELS,
  MeetingService,
  buildLabeledTranscript,
  collapseConsecutive,
  interleaveSegments,
  readWindow,
  INFERENCE_WINDOW_CHUNKS,
};

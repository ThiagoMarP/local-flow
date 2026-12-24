// "Reuniões": past meetings with their summary and transcript. Closed cards fit
// many on the screen; cards are kept by id, so an update from the main process
// never closes one or loses what was running in it.
import { wireConfirm } from "./confirm-button.js";
import { wireCopy } from "./copy-button.js";
import { button, disclosure, element, emptyNote, setText, syncChildren } from "./dom.js";
import { dayLabel, plural, PROFILE_NAMES, timeLabel } from "./format.js";
import { ipcErrorMessage } from "./ipc-error.js";
import { createListSearch } from "./list-search.js";
import { formatOffset, transcriptTurns } from "./meeting-transcript.js";

const NOTHING_FOUND = "Nenhuma reunião com esse texto";
const BADGES = {
  recording: "Gravando",
  processing: "Processando",
  failed: "Não transcrita",
  partial: "Transcrição parcial",
};

function formatLength(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
  return minutes ? `${minutes} min` : `${total} s`;
}

// Summaries made before they had a title of their own all open like this, and a
// small model can hand back the example of the prompt.
const GENERIC_TITLE = /^(ata|resumo)( d[ae] reunião)?$|^assunto principal desta reunião/i;

// The summary opens with "# title". Without one, the meeting goes by its date.
export function meetingTitle(meeting) {
  const title = (String(meeting.summary || "").match(/^#\s+(.+)$/m)?.[1] || "")
    .replace(/\*\*|^\[|\]$/g, "").trim().replace(/\.$/, "");
  if (title && !GENERIC_TITLE.test(title)) return title;
  if (!meeting.at) return "Reunião sem data";
  return `Reunião de ${new Date(meeting.at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}`;
}

// The first sentence of the summary, for a closed card.
export function summaryExcerpt(summary) {
  const line = String(summary || "").split("\n").map((raw) => raw.trim())
    .find((text) => text && !text.startsWith("#"));
  return (line || "").replace(/^[-*]\s+(\[[ xX]\]\s*)?/, "").replaceAll("**", "");
}

export function progressText({ stage, part, parts }) {
  const doing = stage === "summarizing" ? "Resumindo" : "Transcrevendo";
  return parts > 1 ? `${doing} parte ${part} de ${parts}` : `${doing}…`;
}

// Inline **bold** → <strong>, everything else as text.
function appendInline(node, text) {
  for (const part of String(text).split(/(\*\*[^*]+\*\*)/g)) {
    if (/^\*\*[^*]+\*\*$/.test(part)) node.append(element("strong", "", part.slice(2, -2)));
    else if (part) node.append(document.createTextNode(part));
  }
}

// Minimal renderer for the markdown of a summary: headings, bullets, "- [ ]"
// checkboxes and paragraphs. The title is on the card already.
function renderSummary(markdown) {
  const fragment = document.createDocumentFragment();
  let list = null;
  for (const raw of String(markdown).split("\n")) {
    const line = raw.trim();
    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      if (!list) {
        list = element("ul", "meeting-ul");
        fragment.append(list);
      }
      const item = element("li");
      const task = bullet[1].match(/^\[([ xX])\]\s*(.*)$/);
      if (task) {
        item.className = "meeting-check";
        const done = task[1] !== " ";
        const box = element("span", `meeting-box${done ? " checked" : ""}`);
        box.setAttribute("role", "img");
        box.setAttribute("aria-label", done ? "Feito:" : "A fazer:");
        const body = element("span");
        appendInline(body, task[2]);
        item.append(box, body);
      } else {
        appendInline(item, bullet[1]);
      }
      list.append(item);
      continue;
    }
    list = null;
    if (!line || /^#\s/.test(line)) continue;
    const heading = line.match(/^#{2,6}\s+(.*)$/);
    const block = element(heading ? "h3" : "p", heading ? "meeting-h" : "meeting-p");
    appendInline(block, heading ? heading[1] : line);
    fragment.append(block);
  }
  return fragment;
}

// Who spoke and when, one row per turn.
function renderTurns(turns) {
  const list = element("ol", "meeting-turns");
  if (!turns.length) list.append(element("li", "meeting-turn", "(transcrição vazia)"));
  for (const turn of turns) {
    const item = element("li", "meeting-turn");
    item.dataset.speaker = turn.speaker;
    const meta = element("div", "meeting-turn-meta");
    if (turn.label) meta.append(element("span", "meeting-turn-label", turn.label));
    const offset = formatOffset(turn.from);
    if (offset) meta.append(element("time", "", offset));
    item.append(meta, element("p", "meeting-turn-text", turn.text));
    list.append(item);
  }
  return list;
}

export function createMeetingsController({
  listEl,
  countEl,
  searchEl,
  // Short sentences for a screen reader.
  onAnnounce,
}) {
  const cards = new Map();
  const progress = new Map();
  let all = [];
  let generation = 0;
  const search = createListSearch(searchEl, render, () => {
    const found = visibleCards().length;
    onAnnounce?.(found ? plural(found, "reunião encontrada", "reuniões encontradas") : NOTHING_FOUND);
  });

  const canSummarize = (meeting) =>
    meeting.hasTranscript && ["done", "partial"].includes(meeting.state);
  const isBusy = (meeting) => ["recording", "processing"].includes(meeting.state);

  function createCard(meeting) {
    const node = element("article", "meeting-card");
    const id = `meeting-${cards.size}-${Date.now().toString(36)}`;

    const toggle = button({ iconName: "chevron", className: "meeting-toggle" });
    toggle.setAttribute("aria-controls", id);
    const title = element("span", "meeting-title");
    title.id = `${id}-title`;
    node.setAttribute("aria-labelledby", title.id);
    const meta = element("span", "meeting-meta");
    const heading = element("span", "meeting-heading");
    heading.append(title, meta);
    toggle.append(heading);
    const badge = element("span", "badge");
    const remove = button({ iconName: "trash", title: "Excluir reunião", className: "icon-button danger" });
    remove.append(element("span", "button-label"));
    if (meeting.at) {
      const day = new Date(meeting.at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
      remove.setAttribute("aria-label", `Excluir reunião de ${day} às ${timeLabel(meeting.at)}`);
    }
    const head = element("div", "meeting-head");
    head.append(toggle, badge, remove);

    const excerpt = element("p", "meeting-excerpt");
    const working = element("div", "meeting-progress");
    const workingText = element("span");
    const bar = element("span", "cell-bar");
    working.append(workingText, bar);
    working.setAttribute("role", "status");
    const problem = element("div", "meeting-problem");
    const problemText = element("p");
    problemText.setAttribute("role", "alert");
    const retry = button({ label: "Transcrever de novo", iconName: "retry" });
    retry.title = "Usa o áudio guardado no disco. A transcrição atual só é trocada por uma melhor.";
    problem.append(problemText, retry);

    const body = element("div", "meeting-body");
    body.id = id;
    const summary = element("div", "meeting-summary");
    const copySummary = button({ label: "Copiar resumo", iconName: "copy" });
    const summarize = button({ label: "Gerar resumo" });
    const tools = element("div", "meeting-tools");
    // A finished meeting keeps this out of sight until it is opened; one that
    // failed shows it with the problem.
    const redo = button({ label: "Transcrever de novo", iconName: "retry" });
    redo.title = retry.title;
    tools.append(copySummary, summarize, redo);
    const transcript = element("details", "meeting-transcript");
    const transcriptTitle = disclosure();
    body.append(summary, tools, transcript);
    node.append(head, excerpt, working, problem, body);

    let current = null;
    let open = false;
    let running = null;
    let actionError = "";
    let transcriptLoaded = false;
    let transcriptRequest = 0;

    function setOpen(next) {
      open = next;
      toggle.setAttribute("aria-expanded", String(open));
      node.classList.toggle("is-open", open);
      body.hidden = !open;
      excerpt.hidden = open || !excerpt.textContent;
    }

    // Runs work on this meeting from one of its buttons. The answer is the
    // meeting as it stands after it.
    async function run(label, work) {
      if (running) return;
      running = label;
      actionError = "";
      card.update(current);
      let updated = null;
      try {
        updated = await work(current.id);
      } catch (error) {
        actionError = ipcErrorMessage(error);
      }
      running = null;
      progress.delete(current.id);
      if (updated) all = all.map((item) => (item.id === current.id ? { ...item, ...updated } : item));
      render();
      card.update(all.find((item) => item.id === current.id) || current);
    }

    async function loadTranscript() {
      if (!transcript.open || transcriptLoaded) return;
      transcriptLoaded = true;
      const request = ++transcriptRequest;
      let full;
      try {
        full = await window.localFlow.getMeeting(current.id);
        if (request !== transcriptRequest) return;
      } catch (error) {
        if (request !== transcriptRequest) return;
        // Left unloaded, so opening it again tries once more.
        transcriptLoaded = false;
        syncChildren(transcript, [transcriptTitle.node, element("p", "field-note", ipcErrorMessage(error))]);
        transcript.lastElementChild.dataset.tone = "error";
        return;
      }
      const copyTranscript = button({ label: "Copiar transcrição", iconName: "copy" });
      wireCopy(copyTranscript, () => full.transcript);
      syncChildren(transcript, [transcriptTitle.node, copyTranscript, renderTurns(transcriptTurns(full))]);
    }

    function describe(next) {
      const failures = next.failureCount > 0 &&
        plural(next.failureCount, "trecho indisponível", "trechos indisponíveis");
      return [
        next.at && `${dayLabel(next.at)}, ${timeLabel(next.at)}`,
        next.state !== "recording" && formatLength(next.durationSeconds),
        next.turns > 0 && plural(next.turns, "fala", "falas"),
        PROFILE_NAMES[next.profile],
        failures,
        next.interrupted && (next.state === "done" ? "recuperada" : "interrompida"),
      ].filter(Boolean).join(" · ");
    }

    function emptySummary(next) {
      if (next.state === "recording") return "O resumo aparece aqui quando a reunião terminar.";
      if (next.state === "processing") return "O resumo aparece aqui em seguida.";
      if (next.hasTranscript) return "Esta reunião ainda não tem resumo.";
      return next.interrupted
        ? "A gravação foi interrompida. O áudio foi preservado no disco."
        : "Transcrição indisponível. O áudio da reunião foi salvo no disco.";
    }

    const card = {
      node,
      toggle,
      update(next) {
        const before = current;
        current = next;
        node.dataset.state = next.state;
        setText(title, meetingTitle(next));
        setText(meta, describe(next));
        badge.hidden = !BADGES[next.state];
        badge.textContent = BADGES[next.state] || "";
        remove.disabled = isBusy(next) || Boolean(running);
        remove.title = isBusy(next) ? "Aguarde a reunião terminar antes de excluí-la" : "Excluir reunião";

        const step = progress.get(next.id);
        const working_ = running || next.state === "processing";
        working.hidden = !working_;
        if (working_) {
          setText(workingText, step ? progressText(step) : running || "Transcrevendo e resumindo…");
          bar.classList.toggle("is-indeterminate", !(step?.parts > 1));
          bar.style.setProperty("--value", String(step?.parts > 1 ? step.part / step.parts : 0));
        }

        const trouble = actionError || next.error || next.summaryError || "";
        const finished = next.state === "done";
        const canRetry = next.canRetryTranscription === true;
        problem.hidden = Boolean(working_) || (!trouble && (finished || !canRetry));
        setText(problemText, trouble);
        problemText.hidden = !trouble;
        retry.hidden = finished || !canRetry;
        redo.hidden = !finished || !canRetry;
        redo.setAttribute("aria-disabled", String(Boolean(running)));

        const hasSummary = Boolean(next.summary?.trim());
        if (!before || before.summary !== next.summary || before.state !== next.state) {
          summary.replaceChildren(hasSummary
            ? renderSummary(next.summary)
            : element("p", "meeting-empty-summary", emptySummary(next)));
        }
        setText(excerpt, hasSummary ? summaryExcerpt(next.summary) : isBusy(next) || trouble ? "" : emptySummary(next));
        copySummary.hidden = !hasSummary;
        summarize.hidden = !canSummarize(next);
        // Not disabled: the focus stays on it while the summary is made.
        summarize.setAttribute("aria-disabled", String(Boolean(running)));
        summarize.querySelector(".button-label").textContent = hasSummary ? "Refazer resumo" : "Gerar resumo";
        summarize.title = hasSummary ? "Gerar o resumo de novo com o modelo atual" : "";
        tools.hidden = copySummary.hidden && summarize.hidden && redo.hidden;

        transcript.hidden = !next.hasTranscript;
        transcriptTitle.label.textContent = next.turns > 0
          ? `Transcrição (${plural(next.turns, "fala", "falas")})`
          : "Transcrição";
        // Transcribed again: what is on screen is the old one.
        if (before && (before.turns !== next.turns || before.state !== next.state)) {
          transcriptLoaded = false;
          syncChildren(transcript, [transcriptTitle.node]);
          loadTranscript();
        }
        setOpen(open);
      },
    };

    transcript.append(transcriptTitle.node);
    transcript.addEventListener("toggle", loadTranscript);
    toggle.addEventListener("click", () => setOpen(!open));
    excerpt.addEventListener("click", () => setOpen(true));
    wireCopy(copySummary, () => current.summary);
    summarize.addEventListener("click", () =>
      run("Gerando o resumo…", (meetingId) => window.localFlow.regenerateMeetingSummary(meetingId)));
    for (const again of [retry, redo]) {
      again.addEventListener("click", () => {
        run("Transcrevendo de novo…", (meetingId) => window.localFlow.retryMeetingTranscription(meetingId));
        // The progress took the place of this button.
        toggle.focus();
      });
    }
    wireConfirm(remove, "Excluir reunião?", async () => {
      const visible = visibleCards();
      const place = visible.indexOf(card);
      const left = await window.localFlow.removeMeeting(current.id);
      generation += 1;
      all = left;
      render();
      (visible[place + 1] || visible[place - 1])?.toggle.focus();
      if (visible.length === 1) searchEl.focus();
    });
    card.update(meeting);
    return card;
  }

  const visibleCards = () =>
    all.map((meeting) => cards.get(meeting.id)).filter((card) => card && listEl.contains(card.node));

  function render() {
    const shown = all.filter((meeting) => search.matches([
      meeting.summary,
      meetingTitle(meeting),
      meeting.at && `${dayLabel(meeting.at)} ${new Date(meeting.at).toLocaleDateString("pt-BR")}`,
    ]));
    countEl.textContent = search.active ? `${shown.length} de ${all.length}` : String(all.length);
    const kept = new Set(all.map((meeting) => meeting.id));
    for (const id of [...cards.keys()]) if (!kept.has(id)) cards.delete(id);
    syncChildren(listEl, shown.length
      ? shown.map((meeting) => {
          const card = cards.get(meeting.id);
          if (card) card.update(meeting);
          else cards.set(meeting.id, createCard(meeting));
          return cards.get(meeting.id).node;
        })
      : [all.length
          ? emptyNote(NOTHING_FOUND)
          : emptyNote("Nenhuma reunião gravada ainda",
              "Grave uma para ter o que cada lado falou, com horário, e um resumo. Nada sai deste computador.")]);
    search.mark(visibleCards().flatMap(({ node }) =>
      [...node.querySelectorAll(".meeting-title, .meeting-excerpt, .meeting-p, .meeting-ul li")]));
  }

  return {
    async refresh() {
      const request = ++generation;
      const items = await window.localFlow.getMeetings();
      if (request !== generation) return;
      all = Array.isArray(items) ? items : [];
      for (const meeting of all) if (meeting.state !== "processing") progress.delete(meeting.id);
      render();
    },
    // { id, stage, part, parts } of the meeting being worked on.
    showProgress(update) {
      const meeting = all.find((item) => item.id === update?.id);
      if (!meeting) return;
      progress.set(update.id, update);
      cards.get(update.id)?.update(meeting);
    },
  };
}

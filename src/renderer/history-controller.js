// "Histórico": every dictation, grouped by day. Rows are kept by id, so a new
// dictation or a search never closes an editor or throws away what was typed.
import { wireConfirm } from "./confirm-button.js";
import { wireCopy } from "./copy-button.js";
import {
  button, disclosure, element, emptyNote, hasSelection, setText, syncChildren, whileBusy,
} from "./dom.js";
import { countWords, dayKey, dayLabel, formatNumber, plural, timeLabel } from "./format.js";
import { ipcErrorMessage } from "./ipc-error.js";
import { createListSearch } from "./list-search.js";
import { suggestRule } from "./replacement-rule.js";

const NOTHING_FOUND = "Nenhuma transcrição com esse texto";

const keyOf = (item) => item.id || `at-${item.at}`;
const currentText = (item) => item.correctedText || item.text;

// What a dictation keeps of itself, from what it is now back to what was heard.
export function versionsOf(item) {
  return [
    { id: "final", label: "Final", text: currentText(item), title: "O texto como está agora" },
    item.correctedText && {
      id: "initial", label: "Inicial", text: item.text, title: "O texto antes da primeira correção manual",
    },
    item.originalText && item.originalText !== item.text && {
      id: "raw", label: "Original", text: item.originalText, title: "A transcrição antes da revisão e das substituições",
    },
  ].filter(Boolean);
}

export function createHistoryController({
  list,
  count,
  search: searchInput,
  clearButton,
  addReplacementRule,
  // The text of a dictation was corrected here.
  onCorrected,
  // Something was deleted; receives what is left.
  onRemoved,
  // Short sentences for a screen reader.
  onAnnounce,
}) {
  const rows = new Map();
  const groups = new Map();
  let items = [];
  let generation = 0;
  const search = createListSearch(searchInput, render, () => {
    const found = visibleRows().length;
    onAnnounce?.(found ? plural(found, "transcrição encontrada", "transcrições encontradas") : NOTHING_FOUND);
  });

  function createEditor(row) {
    const node = element("div", "history-editor");
    const label = element("label", "history-editor-label", "Corrigir este ditado");
    const input = element("textarea", "history-editor-text");
    input.maxLength = 20000;
    input.rows = 2;
    input.value = currentText(row.item);
    label.append(input);
    const hint = element("p", "history-editor-hint",
      "A correção altera o histórico. Se o texto já foi colado, copie a versão corrigida e substitua no campo.");

    const save = button({ label: "Salvar correção", className: "button primary tiny" });
    const saveAndCopy = button({ label: "Salvar e copiar" });
    const close = button({ label: "Fechar", className: "button ghost tiny" });
    const actions = element("div", "history-editor-actions");
    actions.append(save, saveAndCopy, close);

    const rule = element("details", "history-rule");
    const ruleTitle = disclosure("Criar regra para os próximos ditados (opcional)");
    const ruleHint = element("p", "",
      "Informe só o trecho que costuma sair errado e como ele deve ficar. A regra vale para os próximos ditados.");
    const fields = element("div", "history-rule-fields");
    const [wrong, right] = [["Trecho errado", 120], ["Trecho correto (vazio remove)", 500]].map(([text, limit]) => {
      const field = element("label", "", text);
      const box = element("input");
      box.type = "text";
      box.maxLength = limit;
      field.append(box);
      fields.append(field);
      return box;
    });
    const addRule = button({ label: "Adicionar substituição" });
    fields.append(addRule);
    rule.append(ruleTitle.node, ruleHint, fields);

    const feedback = element("p", "history-editor-feedback");
    feedback.setAttribute("role", "status");
    const say = (text, failed = false) => {
      feedback.textContent = text;
      feedback.classList.toggle("error", failed);
    };

    const saveCorrection = () => whileBusy([save, saveAndCopy], async () => {
      const before = currentText(row.item);
      try {
        const saved = await window.localFlow.saveTranscriptionCorrection(row.item.id, input.value);
        Object.assign(row.item, saved);
        row.update(row.item);
        onCorrected?.(row.item);
        const suggestion = suggestRule(before, currentText(row.item));
        if (suggestion && !wrong.value && !right.value) {
          wrong.value = suggestion.from;
          right.value = suggestion.to;
          rule.open = true;
          ruleTitle.label.textContent = "Fazer essa troca também nos próximos ditados?";
        }
        say("Correção salva no histórico.");
        if (rule.open) rule.scrollIntoView({ block: "nearest" });
        return true;
      } catch (error) {
        say(ipcErrorMessage(error, "Não foi possível salvar a correção."), true);
        return false;
      }
    });

    save.addEventListener("click", saveCorrection);
    saveAndCopy.addEventListener("click", async () => {
      if (!(await saveCorrection())) return;
      try {
        await window.localFlow.copyText(currentText(row.item));
        say("Correção salva e copiada.");
      } catch (error) {
        say(`A correção foi salva, mas não copiada. ${ipcErrorMessage(error)}`, true);
      }
    });
    close.addEventListener("click", () => row.closeEditor());
    addRule.addEventListener("click", () => whileBusy([addRule], async () => {
      try {
        await addReplacementRule(wrong.value, right.value);
        say("Regra salva. Vale a partir do próximo ditado.");
        const hadFocus = rule.contains(document.activeElement);
        rule.open = false;
        if (hadFocus) ruleTitle.node.focus();
      } catch (error) {
        say(error?.message || "Não foi possível salvar a regra.", true);
      }
    }));
    // Esc leaves the editor, unless it would throw away something typed.
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || input.value !== currentText(row.item)) return;
      event.stopPropagation();
      row.closeEditor();
    });
    node.append(label, hint, actions, feedback, rule);
    return { node, input };
  }

  function createRow(first) {
    const node = element("li", "history-row");
    const time = element("time", "history-time");
    const body = element("div", "history-body");
    const text = element("p", "history-text");
    text.title = "Clique para copiar";
    const chips = element("div", "history-versions");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Versões deste ditado");
    chips.hidden = true;
    const more = button({ label: "Mostrar tudo", className: "link-button history-more" });
    more.hidden = true;
    body.append(text, more, chips);

    const actions = element("div", "history-actions");
    const versionsButton = button({ iconName: "versions", title: "Ver as versões", className: "icon-button" });
    const copyButton = button({ iconName: "copy", title: "Copiar", className: "icon-button" });
    const editButton = button({ iconName: "edit", title: "Editar", className: "icon-button" });
    const removeButton = button({ iconName: "trash", title: "Excluir", className: "icon-button danger" });
    removeButton.append(element("span", "button-label"));
    actions.append(versionsButton, copyButton, editButton, removeButton);
    node.append(time, body, actions);
    // The same four buttons are on every row: their names say which row it is.
    for (const [control, name] of [
      [versionsButton, "Ver as versões do ditado"],
      [copyButton, "Copiar o ditado"],
      [editButton, "Editar o ditado"],
      [removeButton, "Excluir o ditado"],
    ]) {
      control.setAttribute("aria-label", first.at ? `${name} de ${timeLabel(first.at)}` : name);
    }

    let editor = null;
    let shown = "final";
    const chipsById = new Map();

    function chipOf({ id, label, title }) {
      let chip = chipsById.get(id);
      if (!chip) {
        chip = button({ label, title, className: "chip" });
        chip.dataset.version = id;
        chip.addEventListener("click", () => {
          showVersion(id);
          measure([row]);
        });
        chipsById.set(id, chip);
      }
      return chip;
    }

    function showVersion(id) {
      const versions = versionsOf(row.item);
      const version = versions.find((item) => item.id === id) || versions[0];
      shown = version.id;
      setText(text, version.text);
      node.dataset.version = shown;
      for (const chip of chips.children) chip.setAttribute("aria-pressed", String(chip.dataset.version === shown));
    }

    function openVersions(open) {
      chips.hidden = !open;
      versionsButton.setAttribute("aria-expanded", String(open));
      if (!open) showVersion("final");
    }

    const row = {
      node,
      text,
      item: first,
      removeButton,
      update(item) {
        row.item = item;
        time.textContent = timeLabel(item.at);
        const versions = versionsOf(item);
        versionsButton.hidden = versions.length < 2;
        syncChildren(chips, versions.map(chipOf));
        if (versions.length < 2) openVersions(false);
        else showVersion(shown);
      },
      closeEditor() {
        if (!editor) return;
        const hadFocus = editor.node.contains(document.activeElement);
        editor.node.remove();
        editor = null;
        node.classList.remove("is-editing");
        editButton.setAttribute("aria-expanded", "false");
        if (hadFocus) editButton.focus();
      },
      // Whether the text has more lines than the row shows. Split in two so a
      // whole list is measured before anything changes.
      isCut: () => node.classList.contains("is-open") || text.scrollHeight > text.clientHeight + 1,
      setCut(cut) {
        more.hidden = !cut;
      },
    };

    const copy = wireCopy(copyButton, () => text.textContent);
    text.addEventListener("click", () => {
      if (!hasSelection(text)) copy();
    });
    more.addEventListener("click", () => {
      const open = node.classList.toggle("is-open");
      more.querySelector(".button-label").textContent = open ? "Mostrar menos" : "Mostrar tudo";
    });
    versionsButton.setAttribute("aria-expanded", "false");
    versionsButton.addEventListener("click", () => openVersions(chips.hidden));
    editButton.setAttribute("aria-expanded", "false");
    editButton.addEventListener("click", () => {
      if (editor) {
        row.closeEditor();
        return;
      }
      editor = createEditor(row);
      node.append(editor.node);
      node.classList.add("is-editing");
      editButton.setAttribute("aria-expanded", "true");
      editor.input.focus();
      // The focus only brings the text; the buttons under it matter too.
      editor.node.scrollIntoView({ block: "nearest" });
    });
    wireConfirm(removeButton, "Excluir?", async () => {
      const visible = visibleRows();
      const place = visible.indexOf(row);
      const left = await window.localFlow.removeTranscription(row.item.id);
      generation += 1;
      items = left;
      render();
      onRemoved?.(items);
      const neighbour = visible[place + 1] || visible[place - 1];
      (neighbour?.removeButton || searchInput).focus();
    });

    row.update(first);
    return row;
  }

  const visibleRows = () => [...rows.values()]
    .filter((row) => row.node.parentNode && list.contains(row.node))
    .sort((a, b) => items.indexOf(a.item) - items.indexOf(b.item));

  function measure(which = visibleRows()) {
    if (!list.offsetParent) return;
    const cut = which.map((row) => row.isCut());
    which.forEach((row, index) => row.setCut(cut[index]));
  }

  function group(day, dayItems) {
    let entry = groups.get(day);
    if (!entry) {
      const node = element("section", "history-day");
      const header = element("header");
      const title = element("h2");
      title.tabIndex = -1;
      const totals = element("p");
      const rowList = element("ul", "history-rows");
      header.append(title, totals);
      node.append(header, rowList);
      entry = { node, title, totals, rowList };
      groups.set(day, entry);
    }
    entry.title.textContent = dayLabel(dayItems[0].at);
    const words = dayItems.reduce((sum, item) => sum + countWords(currentText(item)), 0);
    entry.totals.textContent =
      `${plural(dayItems.length, "ditado", "ditados")} · ${plural(words, "palavra", "palavras")}`;
    syncChildren(entry.rowList, dayItems.map((item) => {
      const key = keyOf(item);
      const row = rows.get(key);
      if (!row) rows.set(key, createRow(item));
      else if (row.item !== item) row.update(item);
      return rows.get(key).node;
    }));
    return entry.node;
  }

  function render() {
    const shown = items.filter((item) => search.matches([item.correctedText, item.text, item.originalText]));
    count.textContent = search.active
      ? `${formatNumber(shown.length)} de ${formatNumber(items.length)}`
      : formatNumber(items.length);
    // "Limpar histórico" erases everything, whatever the search shows.
    clearButton.disabled = !items.length;

    const kept = new Set(items.map(keyOf));
    for (const key of [...rows.keys()]) if (!kept.has(key)) rows.delete(key);
    const byDay = new Map();
    for (const item of shown) {
      const day = item.at ? dayKey(item.at) : "";
      byDay.set(day, [...(byDay.get(day) || []), item]);
    }
    for (const day of [...groups.keys()]) if (!byDay.has(day)) groups.delete(day);
    syncChildren(list, shown.length
      ? [...byDay].map(([day, dayItems]) => group(day, dayItems))
      : [items.length
          ? emptyNote(NOTHING_FOUND)
          : emptyNote("Nenhuma transcrição ainda",
              "Dite com o atalho, em qualquer programa. Cada texto fica guardado aqui, só neste computador.")]);
    search.mark(visibleRows().map((row) => row.text));
    measure();
  }

  wireConfirm(clearButton,
    () => (items.length === 1 ? "Apagar 1 transcrição?" : `Apagar as ${items.length} transcrições?`),
    async () => {
      await window.localFlow.clearTranscriptionHistory();
      // A dictation can have ended meanwhile: read again instead of assuming.
      await load();
      onRemoved?.(items);
      // With nothing left to erase, the button cannot keep the focus.
      if (document.activeElement === document.body) list.closest(".page")?.querySelector("h1").focus();
    });
  // The width decides where the lines break. Not there in the tests.
  let width = 0;
  if (globalThis.ResizeObserver) {
    new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width === width) return;
      width = contentRect.width;
      measure();
    }).observe(list);
  }

  async function load() {
    const request = ++generation;
    const loaded = await window.localFlow.getTranscriptionHistory();
    if (request !== generation) return;
    items = Array.isArray(loaded) ? loaded : [];
    render();
  }

  return {
    load,
    // "Hoje" becomes "Ontem" while the app stays open.
    refreshDay: render,
    // Goes to one day ("2026-12-22"), leaving any search behind.
    reveal(day) {
      if (search.active) {
        searchInput.value = "";
        render();
      }
      const target = groups.get(day);
      target?.node.scrollIntoView({ block: "start" });
      target?.title.focus({ preventScroll: true });
      return Boolean(target);
    },
  };
}

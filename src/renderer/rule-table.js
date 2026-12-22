// Editable table of source → target rules (Substituições and Snippets),
// replacing the old "origem => destino" textarea syntax. The saved shape is
// unchanged: [{ from, to }] and [{ trigger, expansion }].
import { element, icon } from "./dom.js";

export function rowsToRules(rows, { sourceKey, targetKey }) {
  return rows
    .map((row) => ({
      source: String(row.source ?? "").trim(),
      target: String(row.target ?? "").replace(/\r\n/g, "\n").trim(),
    }))
    .filter((row) => row.source)
    .map((row) => ({ [sourceKey]: row.source, [targetKey]: row.target }));
}

// Why a row would be dropped when saved, mirroring the main-process
// normalizer, so the table can say it instead of losing the row silently.
export function ruleRowIssues(rows, { allowEmptyTarget }) {
  const seen = new Set();
  return rows.map((row) => {
    const source = String(row.source ?? "").trim();
    const target = String(row.target ?? "").trim();
    if (!source) return target ? "missing-source" : null;
    const key = source.toLocaleLowerCase("pt-BR");
    if (seen.has(key)) return "duplicate";
    seen.add(key);
    if (source === target) return "same";
    if (!allowEmptyTarget && !target) return "empty-target";
    return null;
  });
}

const ISSUES = {
  duplicate: { field: "source", text: () => "Repetida: só a primeira vale." },
  same: { field: "target", text: () => "Os dois lados são iguais: não muda nada." },
  "empty-target": {
    field: "target",
    text: ({ targetLabel }) => `Falta "${targetLabel}": a regra ainda não vale.`,
  },
  "missing-source": {
    field: "source",
    text: ({ sourceLabel }) => `Falta "${sourceLabel}": a regra ainda não vale.`,
  },
};

const UNDO_MS = 8000;
let nextRowId = 0;

export function createRuleTable({
  container,
  sourceKey,
  targetKey,
  sourceLabel,
  targetLabel,
  sourcePlaceholder,
  targetPlaceholder,
  addLabel,
  multilineTarget = false,
  allowEmptyTarget = false,
  maxRows,
  onChange,
}) {
  const list = document.createElement("div");
  list.className = "rule-rows";
  list.setAttribute("role", "list");
  const addButton = document.createElement("button");
  addButton.type = "button";
  addButton.className = "button secondary tiny rule-add";
  addButton.append(icon("plus"), element("span", "", addLabel));
  // Always on the page, so a screen reader announces what appears in it.
  const undoArea = document.createElement("div");
  undoArea.className = "rule-undo";
  undoArea.setAttribute("role", "status");
  container.replaceChildren(list, undoArea, addButton);
  let undoTimer;

  const sourceOf = (row) => row.querySelector(".rule-source");
  const targetOf = (row) => row.querySelector(".rule-target");

  function readRows() {
    return [...list.children].map((row) => ({
      source: sourceOf(row).value,
      target: targetOf(row).value,
    }));
  }

  function refreshRows() {
    const rows = readRows();
    const issues = ruleRowIssues(rows, { allowEmptyTarget });
    [...list.children].forEach((row, index) => {
      const issue = ISSUES[issues[index]];
      const note = row.querySelector(".rule-issue");
      const text = issue ? issue.text({ sourceLabel, targetLabel }) : "";
      row.classList.toggle("has-issue", Boolean(issue));
      note.hidden = !issue;
      if (note.textContent !== text) note.textContent = text;
      for (const [name, input] of [["source", sourceOf(row)], ["target", targetOf(row)]]) {
        const faulty = issue?.field === name;
        input.setAttribute("aria-invalid", String(faulty));
        if (faulty) input.setAttribute("aria-describedby", note.id);
        else input.removeAttribute("aria-describedby");
      }
      const name = `Remover regra ${rows[index].source.trim() || "vazia"}`;
      const remove = row.querySelector(".rule-remove");
      remove.setAttribute("aria-label", name);
      remove.title = name;
    });
    const full = list.children.length >= maxRows;
    addButton.disabled = full;
    // There is no longer a place for the removed rule to come back to.
    if (full) clearUndo();
  }

  function changed() {
    refreshRows();
    onChange?.();
  }

  function clearUndo() {
    window.clearTimeout(undoTimer);
    undoArea.replaceChildren();
  }

  // Never takes the button away from under the keyboard.
  function expireUndo() {
    if (undoArea.contains(document.activeElement)) {
      undoTimer = window.setTimeout(expireUndo, UNDO_MS);
      return;
    }
    clearUndo();
  }

  function offerUndo(row, index) {
    clearUndo();
    const source = sourceOf(row).value.trim();
    if (!source && !targetOf(row).value.trim()) return;
    const note = document.createElement("p");
    note.className = "field-note";
    note.dataset.tone = "info";
    const text = document.createElement("span");
    text.textContent = source ? `Regra "${source}" removida.` : "Regra removida.";
    const undo = document.createElement("button");
    undo.type = "button";
    undo.className = "button ghost tiny";
    undo.textContent = "Desfazer";
    undo.addEventListener("click", () => {
      list.insertBefore(row, list.children[index] || null);
      clearUndo();
      changed();
      sourceOf(row).focus();
    });
    note.append(text, undo);
    undoArea.append(note);
    undoTimer = window.setTimeout(expireUndo, UNDO_MS);
  }

  function removeRow(row) {
    const index = [...list.children].indexOf(row);
    row.remove();
    offerUndo(row, index);
    changed();
    const neighbour = list.children[index] || list.children[index - 1];
    (neighbour?.querySelector(".rule-remove") || addButton).focus();
  }

  function addRow(rule = {}) {
    const row = document.createElement("div");
    row.className = "rule-row";
    row.setAttribute("role", "listitem");

    const source = document.createElement("input");
    source.type = "text";
    source.className = "rule-source";
    source.maxLength = 120;
    source.placeholder = sourcePlaceholder;
    source.setAttribute("aria-label", sourceLabel);
    source.value = rule[sourceKey] ?? "";

    const arrow = element("span", "rule-arrow");
    arrow.append(icon("arrow"));

    const target = document.createElement(multilineTarget ? "textarea" : "input");
    if (!multilineTarget) target.type = "text";
    else target.rows = 1;
    target.className = "rule-target";
    target.maxLength = multilineTarget ? 4000 : 500;
    target.placeholder = targetPlaceholder;
    target.setAttribute("aria-label", targetLabel);
    target.value = rule[targetKey] ?? "";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button danger rule-remove";
    remove.append(icon("close"));
    remove.addEventListener("click", () => removeRow(row));

    const issue = document.createElement("p");
    nextRowId += 1;
    issue.id = `ruleIssue${nextRowId}`;
    issue.className = "field-note rule-issue";
    issue.dataset.tone = "warning";
    issue.hidden = true;

    for (const input of [source, target]) input.addEventListener("input", changed);
    row.append(source, arrow, target, remove, issue);
    list.append(row);
    return row;
  }

  addButton.addEventListener("click", () => {
    const row = addRow();
    refreshRows();
    sourceOf(row).focus();
  });

  return {
    get() {
      return rowsToRules(readRows(), { sourceKey, targetKey });
    },
    set(rules) {
      clearUndo();
      list.replaceChildren();
      for (const rule of rules || []) addRow(rule);
      refreshRows();
    },
    // Adds one rule without touching the rows being edited. Returns a function
    // that takes it back, or null when the table is full. Does not call
    // onChange: the caller saves.
    add(rule) {
      if (list.children.length >= maxRows) return null;
      const row = addRow(rule);
      refreshRows();
      return () => {
        row.remove();
        refreshRows();
      };
    },
  };
}

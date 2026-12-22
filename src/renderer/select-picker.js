import { icon } from "./dom.js";

const TYPEAHEAD_RESET_MS = 500;
const MENU_MAX_HEIGHT = 280;
const MENU_GAP = 6;
const WINDOW_MARGIN = 8;

function searchable(text) {
  return String(text)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

// Where the list goes: under the trigger, or above it when it does not fit
// below and there is more room on top. It never leaves the window.
export function menuPlacement(rect, desiredHeight, viewport) {
  const below = viewport.height - rect.bottom - MENU_GAP - WINDOW_MARGIN;
  const above = rect.top - MENU_GAP - WINDOW_MARGIN;
  const wanted = Math.min(desiredHeight, MENU_MAX_HEIGHT);
  const opensUp = below < wanted && above > below;
  const height = Math.max(0, Math.min(wanted, opensUp ? above : below));
  const width = Math.min(rect.width, viewport.width - WINDOW_MARGIN * 2);
  return {
    top: opensUp ? rect.top - MENU_GAP - height : rect.bottom + MENU_GAP,
    left: Math.max(WINDOW_MARGIN, Math.min(rect.left, viewport.width - width - WINDOW_MARGIN)),
    width,
    height,
  };
}

// Keep the native select as the source of truth for settings and dictation.
// The visible control only mirrors its options and sends ordinary change events.
//
// Focus never leaves the trigger: the highlighted option is announced through
// aria-activedescendant, so rebuilding the list while it is open (a microphone
// was plugged in) cannot drop the keyboard.
export function createSelectPickers(selects) {
  const pickers = [];
  let active = null;
  let openedAt = null;

  function closeActive({ restoreFocus = false } = {}) {
    if (!active) return;
    const { trigger, menu } = active;
    active.clearSearch();
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    trigger.classList.remove("is-open");
    active = null;
    if (restoreFocus) trigger.focus();
  }

  for (const select of selects) {
    const field = select.closest(".field");
    const label = field?.querySelector(":scope > span");
    if (!field || !label) continue;
    const menuId = select.id === "revisionModeSelect" ? "revisionModeMenu" : `${select.id}Menu`;
    label.id ||= `${select.id}Label`;
    select.classList.add("enhanced-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = select.id === "revisionModeSelect" ? "revisionModeTrigger" : `${select.id}Trigger`;
    trigger.className = "select-trigger";
    // A select-only combobox: the label is the name, the content is the value.
    trigger.setAttribute("role", "combobox");
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", menuId);
    trigger.setAttribute("aria-labelledby", label.id);

    const current = document.createElement("span");
    current.id = `${select.id}Value`;
    current.className = "select-current";
    const chevron = document.createElement("span");
    chevron.className = "select-chevron";
    chevron.setAttribute("aria-hidden", "true");
    trigger.append(current, chevron);
    select.after(trigger);

    const menu = document.createElement("div");
    menu.id = menuId;
    menu.className = "select-menu";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-labelledby", label.id);
    // Scrollable boxes are tab stops in Chromium unless told otherwise.
    menu.tabIndex = -1;
    menu.hidden = true;
    document.body.append(menu);

    let nodes = [];
    let activeIndex = -1;
    let search = "";
    let searchTimer;
    let refocusWhenEnabled = false;

    function clearSearch() {
      window.clearTimeout(searchTimer);
      search = "";
    }

    const picker = { select, trigger, menu, sync, clearSearch };
    pickers.push(picker);

    const isEnabled = (index) => nodes[index]?.getAttribute("aria-disabled") === "false";

    function selectedIndex() {
      return nodes.findIndex((node) => node.dataset.value === select.value);
    }

    function setActive(index, { scroll = true } = {}) {
      activeIndex = index;
      nodes.forEach((node, position) => {
        node.dataset.active = String(position === index);
      });
      if (!nodes[index]) {
        trigger.removeAttribute("aria-activedescendant");
        return;
      }
      trigger.setAttribute("aria-activedescendant", nodes[index].id);
      if (scroll) nodes[index].scrollIntoView({ block: "nearest" });
    }

    // First enabled option from `index` on, walking by `step` and wrapping.
    function moveTo(index, step = 1) {
      for (let count = 0; count < nodes.length; count += 1) {
        const next = (((index + step * count) % nodes.length) + nodes.length) % nodes.length;
        if (isEnabled(next)) {
          setActive(next);
          return;
        }
      }
    }

    function positionMenu() {
      menu.style.maxHeight = "";
      const rect = trigger.getBoundingClientRect();
      openedAt = { top: rect.top, left: rect.left };
      // Before measuring: at this width a long name takes two lines.
      menu.style.width = `${rect.width}px`;
      const frame = menu.offsetHeight - menu.clientHeight;
      const place = menuPlacement(rect, menu.scrollHeight + frame, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      menu.style.left = `${place.left}px`;
      menu.style.top = `${place.top}px`;
      menu.style.width = `${place.width}px`;
      menu.style.maxHeight = `${place.height}px`;
    }

    function open() {
      if (select.disabled || !select.options.length) return;
      closeActive();
      sync();
      menu.hidden = false;
      active = picker;
      trigger.focus({ preventScroll: true });
      trigger.classList.add("is-open");
      trigger.setAttribute("aria-expanded", "true");
      positionMenu();
      moveTo(Math.max(0, selectedIndex()));
    }

    function choose(index) {
      const option = select.options[index];
      if (!option || option.disabled || select.disabled) return;
      const changed = select.value !== option.value;
      select.value = option.value;
      closeActive({ restoreFocus: true });
      sync();
      if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // Typing jumps to the option that starts with the text. Repeating one
    // letter walks through the options that share it, like a native select.
    function typeAhead(character) {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(clearSearch, TYPEAHEAD_RESET_MS);
      search += searchable(character) || character;
      const repeated = [...search].every((letter) => letter === search[0]);
      const query = repeated ? search[0] : search;
      const start = repeated ? activeIndex + 1 : Math.max(0, activeIndex);
      for (let count = 0; count < nodes.length; count += 1) {
        const index = (start + count) % nodes.length;
        if (isEnabled(index) && searchable(select.options[index].textContent).startsWith(query)) {
          setActive(index);
          return;
        }
      }
    }

    function sync() {
      const selected = select.selectedOptions[0];
      const note = selected?.dataset.note;
      current.textContent = selected
        ? `${selected.textContent.trim()}${note ? ` (${note})` : ""}`
        : "Selecione";
      if (select.disabled && document.activeElement === trigger) refocusWhenEnabled = true;
      trigger.disabled = select.disabled;
      if (active === picker && select.disabled) closeActive();
      // A dictation locks some fields for a moment. Give the focus back unless
      // the person has moved on to something else.
      if (!select.disabled && refocusWhenEnabled) {
        refocusWhenEnabled = false;
        if (!document.activeElement || document.activeElement === document.body) trigger.focus();
      }

      const activeValue = nodes[activeIndex]?.dataset.value;
      menu.replaceChildren();
      nodes = [...select.options].map((option, index) => {
        const node = document.createElement("div");
        node.id = `${select.id}Option${index}`;
        node.className = "select-option";
        node.setAttribute("role", "option");
        node.dataset.value = option.value;
        node.dataset.active = "false";
        node.setAttribute("aria-selected", String(option.value === select.value));
        node.setAttribute("aria-disabled", String(option.disabled));
        const name = document.createElement("span");
        name.textContent = option.textContent.trim();
        node.append(name);
        // A note goes with the choice to the trigger; a detail is only for choosing.
        const aside = option.dataset.note || option.dataset.detail;
        if (aside) {
          const hint = document.createElement("span");
          hint.className = "select-note";
          hint.textContent = aside;
          node.append(hint);
        }
        const check = document.createElement("span");
        check.className = "select-check";
        check.append(icon("check"));
        node.append(check);
        node.addEventListener("click", () => choose(index));
        node.addEventListener("pointermove", () => {
          if (activeIndex !== index && isEnabled(index)) setActive(index, { scroll: false });
        });
        menu.append(node);
        return node;
      });
      if (active !== picker) {
        activeIndex = -1;
        return;
      }
      if (!nodes.length) {
        closeActive();
        return;
      }
      positionMenu();
      const kept = nodes.findIndex((node) => node.dataset.value === activeValue);
      moveTo(Math.max(0, kept >= 0 ? kept : selectedIndex()));
    }

    trigger.addEventListener("click", () => {
      if (active === picker) closeActive({ restoreFocus: true });
      else open();
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const isOpen = active === picker;
      const { key } = event;
      if (key === "Tab") {
        // No preventDefault: the focus moves on from the trigger.
        closeActive();
        return;
      }
      if (key === "Escape") {
        if (!isOpen) return;
        event.preventDefault();
        event.stopPropagation();
        closeActive();
        return;
      }
      // A space inside a search belongs to it ("5 minutos").
      const typing = [...key].length === 1 && (key !== " " || (isOpen && search !== ""));
      if (!typing && !["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(key)) return;
      event.preventDefault();
      if (!isOpen) {
        open();
        if (active !== picker) return;
        if (!typing && key !== "Home" && key !== "End") return;
      }
      if (typing) typeAhead(key);
      else if (key === "ArrowDown") moveTo(activeIndex + 1, 1);
      else if (key === "ArrowUp") moveTo(activeIndex < 0 ? nodes.length - 1 : activeIndex - 1, -1);
      else if (key === "Home") moveTo(0, 1);
      else if (key === "End") moveTo(nodes.length - 1, -1);
      else if (activeIndex >= 0) choose(activeIndex);
    });
    trigger.addEventListener("blur", () => {
      if (active === picker) closeActive();
    });
    // Pressing the mouse on the list must not take the focus from the trigger.
    menu.addEventListener("mousedown", (event) => event.preventDefault());
    // The field is a <label> around the hidden select: without this, a click on
    // its text would send the focus to a control nobody can see.
    field.addEventListener("click", (event) => {
      if (event.target.closest("button, a, input, textarea")) return;
      event.preventDefault();
      if (!trigger.disabled) trigger.focus();
    });
    select.addEventListener("change", sync);
    sync();
  }

  document.addEventListener("pointerdown", (event) => {
    if (active && !active.trigger.contains(event.target) && !active.menu.contains(event.target)) closeActive();
  });
  window.addEventListener("resize", () => closeActive());
  // The list is fixed to the window: a scroll that carries the trigger away from
  // it closes it. A scroll that ended just before it opened does not.
  document.addEventListener("scroll", (event) => {
    if (!active || event.target === active.menu) return;
    const rect = active.trigger.getBoundingClientRect();
    if (Math.abs(rect.top - openedAt.top) > 1 || Math.abs(rect.left - openedAt.left) > 1) closeActive();
  }, { capture: true, passive: true });

  return {
    sync: () => pickers.forEach((picker) => picker.sync()),
    close: closeActive,
    focus: (select) => pickers.find((picker) => picker.select === select)?.trigger.focus(),
  };
}

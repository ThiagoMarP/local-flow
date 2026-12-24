// Helpers to build the panel as DOM, never as innerHTML: text from dictations,
// meetings and models must not become markup.
const SVG = "http://www.w3.org/2000/svg";

export function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

// One of the drawings at the top of index.html.
export function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  const use = document.createElementNS(SVG, "use");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

export function setIcon(parent, name) {
  parent.querySelector("use").setAttribute("href", `#icon-${name}`);
}

// A button with an icon, a label or both. Without a visible label, `title` is
// also its name for a screen reader.
export function button({ className = "button secondary tiny", label = "", iconName = "", title = "", onClick }) {
  const node = element("button", className);
  node.type = "button";
  if (iconName) node.append(icon(iconName));
  if (label) node.append(element("span", "button-label", label));
  if (title) node.title = title;
  if (title && !label) node.setAttribute("aria-label", title);
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

// The line that opens and closes a <details>. Its text changes in `label`, so
// the arrow stays.
export function disclosure(text = "") {
  const node = element("summary");
  const label = element("span", "", text);
  node.append(icon("chevron"), label);
  return { node, label };
}

// Writes only what changed: a live region repeats itself when it is rewritten,
// even with the same words, and a search loses its marks with the text.
export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

// Runs `work` for these buttons, once at a time. Meanwhile they look disabled
// but keep the focus, which a button really disabled loses at once.
export async function whileBusy(buttons, work) {
  if (buttons.some((node) => node.getAttribute("aria-disabled") === "true")) return undefined;
  for (const node of buttons) node.setAttribute("aria-disabled", "true");
  try {
    return await work();
  } finally {
    for (const node of buttons) node.removeAttribute("aria-disabled");
  }
}

// A key held down and a double click press again, and by then the button can
// mean something else: "Baixar" is already "Cancelar". Only the first counts.
export function pressOnce(node) {
  node.addEventListener("keydown", (event) => {
    if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault();
  });
  node.addEventListener("click", (event) => {
    if (event.detail > 1) event.stopImmediatePropagation();
  }, true);
}

// Keeps the keyboard on the page when the button under it is disabled or goes
// away. `shelter` has the focus while there is no button to give it to.
export function createFocusKeeper(buttons, shelter = null) {
  const usable = (node) => Boolean(node && !node.disabled && !node.hidden);
  let lost = null;
  if (shelter) shelter.tabIndex = -1;
  return {
    // Before the buttons change: a disabled one drops the focus at once.
    hold() {
      if (buttons.includes(document.activeElement)) lost = document.activeElement;
    },
    // After they changed. `next` gets the focus if the button that had it is
    // gone; without one it goes back to the same button when it can be used
    // again, and null leaves it on the shelter.
    release(next = lost) {
      const focused = document.activeElement;
      const stayed = buttons.includes(focused) && usable(focused);
      const movedOn = ![document.body, shelter, ...buttons].includes(focused);
      if (stayed || movedOn) lost = null;
      if (!lost) return;
      if (usable(next)) {
        lost = null;
        next.focus();
      } else {
        shelter?.focus({ preventScroll: true });
      }
    },
  };
}

// What a list says when it has nothing to show.
export function emptyNote(title, detail = "") {
  const node = element("div", "list-empty");
  node.append(element("p", "list-empty-title", title));
  if (detail) node.append(element("p", "", detail));
  return node;
}

// Makes `nodes` the children of `parent`, in this order, touching only what is
// out of place: what stays keeps its focus, scroll and unsaved text.
export function syncChildren(parent, nodes) {
  const wanted = new Set(nodes);
  for (const child of [...parent.children]) {
    if (!wanted.has(child)) child.remove();
  }
  nodes.forEach((node, index) => {
    const current = parent.children[index];
    if (current !== node) parent.insertBefore(node, current || null);
  });
}

// Whether there is text selected inside `node`: a click that ends a selection
// is not a request to copy the whole thing.
export function hasSelection(node) {
  const selection = window.getSelection?.();
  return Boolean(selection && !selection.isCollapsed && node.contains(selection.anchorNode));
}

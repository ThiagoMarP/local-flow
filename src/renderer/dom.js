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

// The small part of the DOM the dashboard modules use, enough to test focus,
// keyboard and ARIA without a browser. Not a test file: `npm test` only picks
// up *.test.mjs and *.test.cjs.

class FakeEvent {
  constructor(type, { bubbles = false, ...init } = {}) {
    Object.assign(this, init, { type, bubbles });
    this.defaultPrevented = false;
    this.propagationStopped = false;
    this.immediatelyStopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
  stopImmediatePropagation() { this.propagationStopped = this.immediatelyStopped = true; }
}

class FakeTarget {
  constructor() { this.listeners = []; }
  addEventListener(type, handler, options) {
    const capture = options === true || Boolean(options?.capture);
    this.listeners.push({ type, handler, capture });
  }
  dispatchEvent(event) {
    event.target ??= this;
    const path = [];
    for (let node = this; node; node = node.parentNode) path.push(node);
    // Down to the target and, for an event that bubbles, back up.
    const route = [
      ...path.toReversed().map((node) => [node, true]),
      ...(event.bubbles ? path : [this]).map((node) => [node, false]),
    ];
    for (const [node, capture] of route) {
      if (event.propagationStopped) break;
      for (const item of [...node.listeners]) {
        if (item.type !== event.type || item.capture !== capture) continue;
        item.handler(event);
        if (event.immediatelyStopped) break;
      }
    }
    return !event.defaultPrevented;
  }
}

// tag, #id, .class, [name], [name="value"] and :last-child, in any mix.
function matchesSimple(node, selector) {
  if (selector.includes(":last-child") && node.parentNode?.lastElementChild !== node) return false;
  const [, tag, rest] = selector.replace(":last-child", "").match(/^([a-z0-9]*)(.*)$/);
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  return (rest.match(/[.#][\w-]+|\[[^\]]+\]/g) || []).every((part) => {
    if (part[0] === "#") return node.id === part.slice(1);
    if (part[0] === ".") return node.classList.contains(part.slice(1));
    const [, name, value] = part.match(/^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/);
    const found = name.startsWith("data-") ? node.dataset[datasetKey(name)] : node.getAttribute(name);
    return value === undefined ? found != null : found === value;
  });
}

// "a b": b inside of a.
function matchesPath(node, selector) {
  // A space inside of [title="…"] does not separate two steps.
  const steps = selector.trim().split(/\s+(?![^[]*\])/);
  if (!matchesSimple(node, steps.pop())) return false;
  for (let above = node.parentNode; steps.length; above = above.parentNode) {
    if (!above?.matches) return false;
    if (matchesSimple(above, steps.at(-1))) steps.pop();
  }
  return true;
}

const datasetKey = (name) => name.slice(5).replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

class FakeText {
  constructor(data) {
    this.data = String(data);
    this.parentNode = null;
  }
  get textContent() { return this.data; }
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
    this.parentNode = null;
  }
}

class FakeStyle {
  setProperty(name, value) { this[name] = value; }
}

class FakeElement extends FakeTarget {
  constructor(tag, document) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = document;
    this.parentNode = null;
    this.childNodes = [];
    this.dataset = {};
    this.style = new FakeStyle();
    this.attributes = new Map();
    this.hidden = false;
    this.inert = false;
    this.tabIndex = 0;
    this.className = "";
    this.isDisabled = false;
    this.rect = { top: 100, bottom: 130, left: 20, width: 200 };
    const names = () => this.className.split(/\s+/).filter(Boolean);
    this.classList = {
      contains: (name) => names().includes(name),
      add: (name) => { if (!names().includes(name)) this.className = [...names(), name].join(" "); },
      remove: (name) => { this.className = names().filter((item) => item !== name).join(" "); },
      toggle: (name, on = !names().includes(name)) => this.classList[on ? "add" : "remove"](name),
    };
    // A test that expected another node prints both of them. With these in, that
    // was the whole page, and one failure took more than a minute.
    for (const key of ["listeners", "ownerDocument", "parentNode", "childNodes", "style", "rect", "classList"]) {
      Object.defineProperty(this, key, { enumerable: false });
    }
  }
  get id() { return this.attributes.get("id") || ""; }
  set id(value) { this.attributes.set("id", String(value)); }
  get title() { return this.attributes.get("title") || ""; }
  set title(value) { this.attributes.set("title", String(value)); }
  get disabled() { return this.isDisabled; }
  set disabled(value) {
    this.isDisabled = Boolean(value);
    // Chromium takes the focus away from a control that is disabled.
    if (value && this.ownerDocument.activeElement === this) this.ownerDocument.moveFocus(null);
  }
  get children() { return this.childNodes.filter((node) => node instanceof FakeElement); }
  get textContent() { return this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(...(value ? [String(value)] : [])); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  get parentElement() { return this.parentNode instanceof FakeElement ? this.parentNode : null; }
  // Null for what is not on the screen, like the browser says it.
  get offsetParent() {
    for (let node = this; node !== this.ownerDocument.body; node = node.parentNode) {
      if (!node || node.hidden) return null;
    }
    return this.ownerDocument.body;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) {
    for (let item = node; item; item = item.parentNode) if (item === this) return true;
    return false;
  }
  insertBefore(node, before) {
    if (node instanceof FakeFragment) {
      for (const child of [...node.childNodes]) this.insertBefore(child, before);
      return;
    }
    node.remove();
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(index, 0, node);
    node.parentNode = this;
  }
  append(...nodes) {
    for (const node of nodes) this.insertBefore(typeof node === "string" ? new FakeText(node) : node, null);
  }
  after(node) {
    const next = this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1];
    this.parentNode.insertBefore(node, next || null);
  }
  remove() {
    if (!this.parentNode) return;
    const { ownerDocument } = this;
    const hadFocus = this.contains(ownerDocument.activeElement);
    this.parentNode.childNodes = this.parentNode.childNodes.filter((child) => child !== this);
    this.parentNode = null;
    if (hadFocus) ownerDocument.moveFocus(null);
  }
  replaceChildren(...nodes) {
    for (const child of [...this.childNodes]) child.remove();
    this.append(...nodes);
  }
  matches(selector) {
    return selector.split(",").some((part) => matchesPath(this, part));
  }
  closest(selector) {
    for (let node = this; node?.matches; node = node.parentNode) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    if (selector.startsWith(":scope > ")) {
      return this.children.filter((child) => child.matches(selector.slice(9)));
    }
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { ...this.rect }; }
  scrollIntoView() { this.scrolled = true; }
  // A canvas that takes everything and shows nothing.
  getContext() {
    return {
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData() {},
      fillRect() {},
    };
  }
  toDataURL() { return "data:,"; }
  get scrollHeight() { return this.children.length * 32; }
  get offsetHeight() { return 2; }
  get clientHeight() { return 0; }
  focus() {
    if (this.disabled || this.hidden || !this.ownerDocument.body.contains(this)) return;
    this.ownerDocument.moveFocus(this);
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true }));
  }
}

class FakeFragment extends FakeElement {
  constructor(document) { super("fragment", document); }
}

class FakeSelect extends FakeElement {
  constructor(document) { super("select", document); this.chosen = undefined; }
  get options() { return this.children; }
  // Like the browser: the chosen option, or the first one while it is absent.
  get selectedOptions() {
    if (this.chosen === null) return [];
    const option = this.children.includes(this.chosen) ? this.chosen : this.children[0];
    return option ? [option] : [];
  }
  get value() { return this.selectedOptions[0]?.value ?? ""; }
  set value(value) { this.chosen = this.children.find((option) => option.value === value) ?? null; }
}

export function installFakeDom() {
  const document = new FakeTarget();
  document.createElement = (tag) => {
    if (tag === "select") return new FakeSelect(document);
    const node = new FakeElement(tag, document);
    if (tag === "input" || tag === "textarea" || tag === "option") node.value = "";
    return node;
  };
  document.createElementNS = (_namespace, tag) => new FakeElement(tag, document);
  document.createTextNode = (text) => new FakeText(text);
  document.createDocumentFragment = () => new FakeFragment(document);
  document.querySelector = (selector) => document.body.querySelector(selector);
  document.querySelectorAll = (selector) => document.body.querySelectorAll(selector);
  document.hasFocus = () => true;
  document.documentElement = new FakeElement("html", document);
  document.moveFocus = (node) => {
    const previous = document.activeElement;
    const next = node || document.body;
    if (previous === next) return;
    document.activeElement = next;
    if (previous !== document.body) previous.dispatchEvent(new FakeEvent("blur"));
    if (next !== document.body && document.activeElement === next) next.dispatchEvent(new FakeEvent("focus"));
  };
  document.body = new FakeElement("body", document);
  document.body.parentNode = document;
  document.activeElement = document.body;

  const window = new FakeTarget();
  document.parentNode = window;
  Object.assign(window, {
    innerWidth: 900,
    innerHeight: 700,
    setTimeout: (...args) => {
      const timer = globalThis.setTimeout(...args);
      // A pending "Desfazer" must not hold the test process open.
      timer?.unref?.();
      return timer;
    },
    clearTimeout: (...args) => globalThis.clearTimeout(...args),
    setInterval: (...args) => globalThis.setInterval(...args),
    clearInterval: (...args) => globalThis.clearInterval(...args),
    getSelection: () => null,
  });
  const mediaDevices = new FakeTarget();
  mediaDevices.enumerateDevices = async () => [];

  Object.assign(globalThis, { document, window, Event: FakeEvent, HTMLSelectElement: FakeSelect });
  Object.defineProperty(globalThis, "navigator", { value: { mediaDevices }, configurable: true });

  // <label class="field"><span>label</span><select id>…</select></label>
  function field(id, options = [], label = id) {
    const select = document.createElement("select");
    select.id = id;
    for (const [value, text, extra] of options) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      Object.assign(option, extra);
      select.append(option);
    }
    const wrapper = document.createElement("label");
    wrapper.className = "field";
    const name = document.createElement("span");
    name.textContent = label;
    wrapper.append(name, select);
    document.body.append(wrapper);
    return select;
  }

  function press(node, key, init = {}) {
    const event = new FakeEvent("keydown", { bubbles: true, key, ...init });
    node.dispatchEvent(event);
    return event;
  }

  return { document, window, mediaDevices, field, press, Event: FakeEvent };
}

const TOKEN = /<!--[\s\S]*?-->|<(\/?)([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+/g;
const FLAGS = { hidden: "hidden", inert: "inert", disabled: "disabled", checked: "checked" };

// Puts the <body> of the panel's own page in the document. It only reads what
// that page has: double-quoted attributes and "/>" where nothing goes inside.
export function loadPage(html) {
  let parent = document.body;
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  for (const [text, closing, tag, attributes, empty] of body.matchAll(TOKEN)) {
    if (!tag) {
      if (!text.startsWith("<!--") && text.trim()) parent.append(text.replace(/\s+/g, " ").trim());
      continue;
    }
    if (closing) {
      parent = parent.parentNode;
      continue;
    }
    const node = document.createElement(tag);
    for (const [, name, value = ""] of attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
      if (name === "class") node.className = value;
      else if (name.startsWith("data-")) node.dataset[datasetKey(name)] = value;
      else if (FLAGS[name]) node[FLAGS[name]] = true;
      else if (name === "selected") parent.chosen = node;
      else if (name === "tabindex") node.tabIndex = Number(value);
      else {
        node.setAttribute(name, value);
        if (name === "value") node.value = value;
      }
    }
    parent.append(node);
    if (!empty) parent = node;
  }
  if (parent !== document.body) throw new Error(`tag sem fechamento: ${parent.tagName}`);
}

export const byId = (id) => document.body.querySelector(`#${id}`);

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

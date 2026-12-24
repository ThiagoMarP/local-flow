// The small part of the DOM the dashboard modules use, enough to test focus,
// keyboard and ARIA without a browser. Not a test file: `npm test` only picks
// up *.test.mjs and *.test.cjs.

class FakeEvent {
  constructor(type, { bubbles = false, ...init } = {}) {
    Object.assign(this, init, { type, bubbles });
    this.defaultPrevented = false;
    this.propagationStopped = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.propagationStopped = true; }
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
    const run = (node, capture) => {
      for (const item of [...node.listeners]) {
        if (item.type === event.type && (node === event.target || item.capture === capture)) {
          item.handler(event);
        }
      }
    };
    for (const node of path.slice(1).reverse()) run(node, true);
    run(this, false);
    if (event.bubbles) {
      for (const node of path.slice(1)) {
        if (event.propagationStopped) break;
        run(node, false);
      }
    }
    return !event.defaultPrevented;
  }
}

function matchesSimple(node, selector) {
  const lastChild = selector.endsWith(":last-child");
  const base = selector.replace(":last-child", "");
  if (lastChild && node.parentNode?.lastElementChild !== node) return false;
  const [, tag, rest] = base.match(/^([a-z]*)(.*)$/);
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  return (rest.match(/[.#][\w-]+/g) || []).every((part) =>
    part[0] === "#" ? node.id === part.slice(1) : node.classList.contains(part.slice(1)));
}

class FakeElement extends FakeTarget {
  constructor(tag, document) {
    super();
    this.tagName = tag.toUpperCase();
    this.ownerDocument = document;
    this.parentNode = null;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = new Map();
    this.text = "";
    this.hidden = false;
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
  }
  get id() { return this.attributes.get("id") || ""; }
  set id(value) { this.attributes.set("id", String(value)); }
  get disabled() { return this.isDisabled; }
  set disabled(value) {
    this.isDisabled = Boolean(value);
    // Chromium takes the focus away from a control that is disabled.
    if (value && this.ownerDocument.activeElement === this) this.ownerDocument.moveFocus(null);
  }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this.text = String(value); }
  get lastElementChild() { return this.children.at(-1) || null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  contains(node) {
    for (let item = node; item; item = item.parentNode) if (item === this) return true;
    return false;
  }
  insertBefore(node, before) {
    node.remove();
    const index = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(index, 0, node);
    node.parentNode = this;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  after(node) {
    const next = this.parentNode.children[this.parentNode.children.indexOf(this) + 1];
    this.parentNode.insertBefore(node, next || null);
  }
  remove() {
    if (!this.parentNode) return;
    const { ownerDocument } = this;
    const hadFocus = this.contains(ownerDocument.activeElement);
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
    if (hadFocus) ownerDocument.moveFocus(null);
  }
  replaceChildren(...nodes) {
    this.text = "";
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }
  matches(selector) {
    return selector.split(",").some((part) => matchesSimple(this, part.trim()));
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
  document.moveFocus = (node) => {
    const previous = document.activeElement;
    const next = node || document.body;
    if (previous === next) return;
    document.activeElement = next;
    if (previous !== document.body) previous.dispatchEvent(new FakeEvent("blur"));
  };
  document.body = new FakeElement("body", document);
  document.body.parentNode = document;
  document.activeElement = document.body;

  const window = new FakeTarget();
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

export const byId = (id) => document.body.querySelector(`#${id}`);

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

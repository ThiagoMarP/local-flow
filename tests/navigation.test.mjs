import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDom } from "./fake-dom.mjs";
import { createPages, createTabs } from "../src/renderer/navigation.js";

function parts(names, tag, attribute) {
  return names.map((name) => {
    const node = document.createElement(tag);
    node.dataset[attribute] = name;
    document.body.append(node);
    return node;
  });
}

test("uma página por vez, e o título recebe o foco só quando não foi o mouse", () => {
  installFakeDom();
  const items = parts(["home", "history"], "button", "page");
  const pages = parts(["home", "history"], "section", "page");
  for (const page of pages) page.append(document.createElement("h1"));
  const opened = [];
  const navigation = createPages({ items, pages, onOpen: (name) => opened.push(name) });

  items[1].focus();
  items[1].click();
  assert.deepEqual(pages.map((page) => page.hidden), [true, false]);
  assert.deepEqual(items.map((item) => item.getAttribute("aria-current")), [null, "page"]);
  assert.equal(document.activeElement, items[1]);

  assert.equal(navigation.open("home"), true);
  assert.equal(document.activeElement, pages[0].children[0]);
  assert.equal(navigation.current, "home");
  assert.deepEqual(opened, ["history", "home"]);
});

test("página que não existe deixa tudo como está", () => {
  installFakeDom();
  const items = parts(["home"], "button", "page");
  const pages = parts(["home"], "section", "page");
  const navigation = createPages({ items, pages, onOpen: () => assert.fail("nada abriu") });
  assert.equal(navigation.open("perfil"), false);
  assert.equal(pages[0].hidden, false);
});

test("as abas têm uma parada de Tab, e as setas abrem dando a volta", () => {
  const { press } = installFakeDom();
  const names = ["dictation", "meetings", "system"];
  const tabs = parts(names, "button", "section");
  const panels = names.map((name) => {
    const panel = document.createElement("div");
    panel.id = name;
    document.body.append(panel);
    return panel;
  });
  const scroller = { scrollTop: 300 };
  const { open } = createTabs({ tabs, panels, scroller });
  open("dictation");
  assert.equal(scroller.scrollTop, 0);
  const chosen = () => tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  tabs[0].focus();
  for (const [key, expected] of [["ArrowRight", 1], ["End", 2], ["ArrowRight", 0], ["ArrowLeft", 2], ["Home", 0]]) {
    assert.equal(press(document.activeElement, key).defaultPrevented, true);
    assert.equal(chosen(), expected, key);
    assert.equal(document.activeElement, tabs[expected]);
    assert.deepEqual(tabs.map((tab) => tab.tabIndex), tabs.map((_, index) => (index === expected ? 0 : -1)));
    assert.deepEqual(panels.map((panel) => panel.hidden), panels.map((_, index) => index !== expected));
  }
  assert.equal(press(document.activeElement, "a").defaultPrevented, false);
});

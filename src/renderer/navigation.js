// The pages of the sidebar and the tabs of Configurações.

// One page at a time. `items` are the buttons of the sidebar and `pages` the
// sections, both with data-page. Each page keeps its own scroll.
export function createPages({ items, pages, onOpen }) {
  let current = "home";
  const focusTitle = () =>
    pages.find((page) => !page.hidden)?.querySelector("h1")?.focus({ preventScroll: true });

  // Going there with the keyboard or from another page lands on the title, so
  // a screen reader says where it is; a click on the sidebar stays on it.
  function open(name, { focusTitle: toTitle = true } = {}) {
    const page = pages.find((section) => section.dataset.page === name);
    if (!page) return false;
    current = name;
    for (const item of items) {
      const active = item.dataset.page === name;
      item.classList.toggle("active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    for (const section of pages) section.hidden = section !== page;
    onOpen(name);
    if (toTitle) focusTitle();
    return true;
  }

  for (const item of items) {
    item.addEventListener("click", () => open(item.dataset.page, { focusTitle: false }));
  }

  return {
    open,
    // Where the keyboard goes when what it was on left the page.
    focusTitle,
    get current() {
      return current;
    },
  };
}

// Tabs with a panel each: `tabs` are buttons whose data-section is the id of
// the panel. One tab stop; the arrows move and open.
export function createTabs({ tabs, panels, scroller, onOpen }) {
  function open(id, { focus = false } = {}) {
    const chosen = tabs.find((tab) => tab.dataset.section === id);
    if (!chosen) return;
    for (const tab of tabs) {
      tab.setAttribute("aria-selected", String(tab === chosen));
      tab.tabIndex = tab === chosen ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.id !== id;
    scroller.scrollTop = 0;
    if (focus) chosen.focus();
    onOpen?.(id);
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => open(tab.dataset.section));
    tab.addEventListener("keydown", (event) => {
      const next = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index - 1 + tabs.length) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      open(tabs[next].dataset.section, { focus: true });
    });
  });

  return { open };
}

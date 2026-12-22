// Puts the moving backdrop behind the page that is open: where its dark
// clearing goes, how big the logo is and whether anybody is looking.
import { createFieldController } from "./field-controller.js";
import { ditherFade } from "./pixels.js";

const clamp = (value, least, most) => Math.min(most, Math.max(least, value));

// The clearing follows the words and buttons of Início, and the light fades
// before the cards. `titlebar` is what Windows leaves free beside its own
// buttons. In CSS pixels of the window.
export function stageLayout({ hero, cards, aside, atom, titlebar }) {
  return {
    focus: {
      x: hero.left + hero.width / 2,
      y: hero.top + hero.height / 2,
      rx: clamp(hero.width * 0.42, 220, 270),
      ry: clamp(hero.height * 0.44, 168, 210),
    },
    fade: { edge: cards.top, reach: 60, amount: 0.82 },
    buttons: titlebar?.width ? { left: titlebar.right, bottom: titlebar.bottom } : null,
    aside,
    atom,
  };
}

export function createStage({ backdrop, atom, mark, hero, cards }) {
  const field = createFieldController({ backdrop, atom, mark });
  const page = hero.parentElement;
  const overlay = navigator.windowControlsOverlay;

  function layout() {
    // Not there while another page is open: keep the last one.
    if (!hero.offsetParent) return;
    field.setLayout(stageLayout({
      hero: hero.getBoundingClientRect(),
      cards: cards.getBoundingClientRect(),
      aside: page.getBoundingClientRect().left,
      atom: atom.parentElement.clientHeight,
      titlebar: overlay?.getTitlebarAreaRect(),
    }));
  }

  // Also fires when Início opens, because the size leaves zero.
  new ResizeObserver(layout).observe(hero);
  page.addEventListener("scroll", layout, { passive: true });
  overlay?.addEventListener("geometrychange", layout);
  window.addEventListener("focus", () => field.setPresence({ focused: true }));
  window.addEventListener("blur", () => field.setPresence({ focused: false }));
  // The window keeps saying it is visible while it is hidden or minimized, so
  // the main process tells.
  window.localFlow.onWindowState(({ visible }) => field.setPresence({ visible }));
  // The same cells standing still, for the open page in the sidebar. The height
  // is a multiple of the dither, so it repeats without a seam.
  document.documentElement.style.setProperty("--fade",
    `url(${ditherFade({ cols: 28, rows: 16, color: "#4d9fff", strength: 0.7 })})`);

  return {
    setState: field.setState,
    setLevel: field.setLevel,
    setPage(name) {
      field.setScene(name === "home");
    },
  };
}

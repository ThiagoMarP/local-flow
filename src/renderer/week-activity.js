// "Sua semana" on Início: words per day over the last seven days, drawn in
// cells, with the total in pixel digits. Pointing at a day shows its number.
import { element } from "./dom.js";
import { dayLabel, formatNumber, plural } from "./format.js";
import { formatTimeSaved, timeSavedMinutes } from "./stats.js";

// Cells in the tallest bar.
const ROWS = 12;

// Cells lit for each value. A day with any word lights at least one, or it
// would look like a day without dictation.
export function barHeights(values, rows = ROWS) {
  const most = Math.max(...values, 0);
  return values.map((value) => (value > 0 ? Math.max(1, Math.round((value / most) * rows)) : 0));
}

// "2026-12-22" as a local date: new Date("2026-12-22") would be read as UTC and
// land on the day before in Brazil.
function localDate(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12);
}

export function createWeekActivity({ chart, figure, unit, saved, total, onOpenDay }) {
  let week = { words: 0 };
  let days = [];
  let current = 6;

  function showFigure(day) {
    figure.textContent = formatNumber(day ? day.words : week.words);
    const words = (day || week).words === 1 ? "palavra" : "palavras";
    unit.textContent = day ? `${words} · ${shortName(day)}` : `${words} em 7 dias`;
  }

  function shortName(day) {
    const label = dayLabel(localDate(day.date).getTime());
    return label === "Hoje" || label === "Ontem"
      ? label.toLowerCase()
      : localDate(day.date).toLocaleDateString("pt-BR", { weekday: "long" }).replace("-feira", "");
  }

  function setCurrent(index) {
    current = index;
    [...chart.children].forEach((item, position) => {
      item.children[0].tabIndex = position === current ? 0 : -1;
    });
  }

  function buildDay(day, height, index) {
    const item = element("li");
    const node = element("button", "week-day");
    node.type = "button";
    const date = localDate(day.date);
    const words = plural(day.words, "palavra", "palavras");
    const dictations = plural(day.transcriptions, "ditado", "ditados");
    node.setAttribute("aria-label",
      `${dayLabel(date.getTime())}: ${words} em ${dictations}. Abrir no histórico`);
    node.classList.toggle("is-today", index === days.length - 1);
    const bar = element("span", "week-bar");
    bar.style.setProperty("--rows", String(height));
    node.append(bar, element("span", "week-letter",
      date.toLocaleDateString("pt-BR", { weekday: "narrow" })));
    node.addEventListener("pointerenter", () => showFigure(day));
    node.addEventListener("focus", () => {
      setCurrent(index);
      showFigure(day);
    });
    for (const leaving of ["pointerleave", "blur"]) node.addEventListener(leaving, () => showFigure(null));
    node.addEventListener("click", () => onOpenDay?.(day.date));
    item.append(node);
    return item;
  }

  chart.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const target = step ? current + step : { Home: 0, End: days.length - 1 }[event.key];
    if (target === undefined || !days[target]) return;
    event.preventDefault();
    chart.children[target].children[0].focus();
  });

  return {
    show(summary) {
      ({ week, days } = summary);
      const focused = [...chart.children].findIndex((item) => item.contains(document.activeElement));
      const heights = barHeights(days.map((day) => day.words));
      chart.replaceChildren(...days.map((day, index) => buildDay(day, heights[index], index)));
      setCurrent(focused >= 0 ? focused : days.length - 1);
      if (focused >= 0) chart.children[focused].children[0].focus();
      else showFigure(null);
      saved.textContent = formatTimeSaved(timeSavedMinutes(week.words));
      total.textContent = formatNumber(summary.total.transcriptions);
    },
  };
}

// How the panel writes numbers, times and names, in Portuguese.

// For what was saved with only the profile. Which Parakeet it was is not known:
// the names of the models installed now come from main.
export const PROFILE_NAMES = {
  fast: "Small",
  standard: "Medium",
  accurate: "Large V3 Turbo",
  parakeet: "Parakeet",
};

// "Parakeet Ultra · veloz e preciso" -> "Parakeet Ultra"
export function shortModelName(name) {
  return name.split(" · ")[0];
}

const pad = (value) => String(value).padStart(2, "0");

// A running clock: "00:07", "12:40", "1:02:09".
export function formatClock(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const rest = `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

// How long something took: "0,8 s", "14 s", "2 min 05 s".
export function formatElapsed(milliseconds) {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 9.95) return `${Math.max(0.1, seconds).toFixed(1).replace(".", ",")} s`;
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  return `${Math.floor(total / 60)} min ${pad(total % 60)} s`;
}

export function formatNumber(value) {
  return Number(value || 0).toLocaleString("pt-BR");
}

export function plural(count, one, many) {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

export function countWords(text) {
  return String(text || "").split(/\s+/).filter(Boolean).length;
}

export function timeLabel(at) {
  if (!at) return "";
  return new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

// The local calendar day, as "2026-12-22".
export function dayKey(at) {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dayLabel(at, now = Date.now()) {
  if (!at) return "Sem data";
  const key = dayKey(at);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (key === dayKey(today)) return "Hoje";
  if (key === dayKey(yesterday)) return "Ontem";
  const date = new Date(at);
  const label = date.toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// Text ready to be searched: no capitals and no accents. In Portuguese that
// keeps one character for each of the original, so a match can be found back.
export function fold(text) {
  return String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

// A status sentence as a title and what comes after it: "Não consegui colar;
// use Ctrl+V." is a headline and an instruction. The rest of the app keeps using
// the whole sentence.
export function splitStatus(message) {
  const text = String(message || "").trim();
  const cut = text.match(/[:;.]\s+/);
  const title = (cut ? text.slice(0, cut.index) : text).replace(/\.$/, "");
  const detail = cut ? text.slice(cut.index + cut[0].length) : "";
  return { title, detail: detail.charAt(0).toUpperCase() + detail.slice(1) };
}

// Parakeet v3 picks the language on its own and cannot be pinned to Portuguese.
// Sometimes it decides a Brazilian Portuguese dictation is English and maps the
// sounds onto English words. Function words give that away: technical terms
// (API, token, Electron) are not in these lists, so a Portuguese sentence full
// of jargon still reads as Portuguese.

// Words that are not also common Portuguese words. "a", "no", "do", "for",
// "come" and "more" are left out on purpose.
const ENGLISH_FUNCTION_WORDS = new Set([
  "the", "and", "of", "to", "is", "was", "were", "are", "be", "been",
  "he", "she", "they", "we", "you", "it", "i", "my", "your", "his", "her",
  "their", "our", "that", "this", "those", "these", "with", "have", "has",
  "had", "in", "on", "at", "from", "by", "or", "if", "but", "not", "just",
  "what", "which", "would", "will", "there", "an", "about", "into",
]);

const PORTUGUESE_FUNCTION_WORDS = new Set([
  "o", "e", "de", "que", "não", "pra", "para", "com", "um", "uma", "eu",
  "você", "ele", "ela", "isso", "esse", "essa", "está", "tá", "mas", "mais",
  "muito", "também", "meu", "minha", "os", "das", "dos", "na", "em", "por",
  "se", "é", "foi", "vai", "tem", "estou", "aqui", "agora", "então", "já",
  "da", "ao", "nos", "nas", "como", "quando", "porque", "sobre", "gente",
]);

const MIN_ENGLISH_HITS = 3;
// Parakeet also code-switches inside a Portuguese dictation ("You queria
// ajustar", "and when you fecha"). Portuguese still wins the count there, so a
// share of English function words this high is drift as well. Real Portuguese
// dictations in the history stay under 5%; the mixed ones start near 8%.
const MIXED_ENGLISH_SHARE = 0.08;

// Parakeet also knows Russian, Ukrainian, Bulgarian and Greek. On short
// dictations it can pick one of them ("e pode seguir" came out as "Ипоти").
// Portuguese never uses these alphabets, so a single letter is enough.
const FOREIGN_SCRIPT = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

// Product and coding jargon that carries English function words. Brazilians say
// these inside Portuguese sentences, so they say nothing about the language.
const ENGLISH_JARGON = [
  "sign in", "sign on", "log in", "opt in", "check in", "plug in", "built in",
  "drag and drop", "copy and paste", "plug and play", "look and feel",
  "trial and error", "step by step", "row by row", "side by side",
  "end to end", "peer to peer", "back to back", "speech to text",
  "text to speech", "call to action", "add to cart", "pull to refresh",
  "how to", "to do", "to do list", "point of sale", "proof of concept",
  "source of truth", "state of the art", "terms of service", "out of the box",
  "work in progress", "pull request", "just in time", "on demand", "on call",
];
const JARGON_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...ENGLISH_JARGON]
    .sort((left, right) => right.length - left.length)
    .map((phrase) => phrase.replace(/ /g, "[\\s-]+"))
    .join("|")})(?![\\p{L}\\p{N}])`,
  "gu",
);

function countFunctionWords(text) {
  const words = String(text || "")
    .toLowerCase()
    .replace(JARGON_PATTERN, " ")
    .split(/[^\p{L}']+/u)
    .filter(Boolean);
  let englishHits = 0;
  let portugueseHits = 0;
  for (const word of words) {
    if (ENGLISH_FUNCTION_WORDS.has(word)) englishHits += 1;
    if (PORTUGUESE_FUNCTION_WORDS.has(word)) portugueseHits += 1;
  }
  return { englishHits, portugueseHits };
}

function looksLikeLanguageDrift(text) {
  const counts = countFunctionWords(text);
  const foreignScript = FOREIGN_SCRIPT.test(String(text || ""));
  const { englishHits, portugueseHits } = counts;
  const englishShare = englishHits / Math.max(1, englishHits + portugueseHits);
  return {
    ...counts,
    foreignScript,
    drifted:
      foreignScript ||
      (englishHits >= MIN_ENGLISH_HITS && englishShare >= MIXED_ENGLISH_SHARE),
  };
}

module.exports = { countFunctionWords, looksLikeLanguageDrift };

// Only unambiguous spoken edits are handled here. Everything else can be
// reviewed once by the local model, with the original kept on rejection.
const TIME = "(?:uma|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|\\d{1,2}(?::\\d{2})?)";
// A single period ends the previous sentence ("Ele tirou 10. Quer dizer, 2 a
// mais que eu."), so only a pause (comma, semicolon, ellipsis) marks an edit.
const TIME_CORRECTION = new RegExp(
  `(?<![\\p{L}\\p{N}])(às|as)\\s+${TIME}\\s*(?:\\.{2,}|…|[,;])\\s*(?:não\\s*,\\s*|quer dizer\\s*,?\\s*)(às|as)\\s+(${TIME})(?=$|[^\\p{L}\\p{N}])`,
  "giu",
);
const NUMBER_CORRECTION = /(?<![\p{L}\p{N}])(\d+(?:[.:/-]\d+)*)\s*(?:\.{2,}|…|[,;])\s*(?:não\s*,\s*|quer dizer\s*,?\s*)(\d+(?:[.:/-]\d+)*)(?=$|[^\p{L}\p{N}])/giu;
const LIST_MARKER = /\b(primeiro|segundo|terceiro|quarto)\s*[:,]\s*/giu;
const ORDINALS = ["primeiro", "segundo", "terceiro", "quarto"];
const DATE_WORDS = "(?:hoje|amanhã|amanha|segunda|terça|terca|quarta|quinta|sexta|sábado|sabado|domingo)";
const DATE_CORRECTION = new RegExp(
  `(?<![\\p{L}\\p{N}])${DATE_WORDS}\\s*(?:\\.+|…|,)\\s*(?:quer dizer|corrigindo)\\s*,?\\s*(${DATE_WORDS})(?=\\s*(?:[.!?]|$))`,
  "giu",
);
// The new object must close the sentence. When a verb follows it ("cancelei a
// reunião, quer dizer, a gente adiou") it is a new clause, not an edit.
const NOUN_CORRECTION = /(?<![\p{L}\p{N}])(o|a|os|as)\s+[\p{L}]{3,}\s*(?:\.{2,}|…|,)\s*(?:quer dizer|corrigindo)\s*,?\s*(o|a|os|as)\s+([\p{L}]{3,})(?=\s*(?:[.!?]|$))/giu;
// Only at the start of a sentence. Later on, the same word twice usually joins
// two clauses: "falei com ela, ela disse que sim".
const HESITANT_REPEAT = /(?<=^|[.!?…:;\n]\s*)(eu|nós|você|vocês|ele|ela|preciso|quero|vamos)(?:\s*,\s*|\s+)\1(?=$|[^\p{L}\p{N}])/giu;

const ABBREVIATION_END = /(?:^|[^\p{L}])(?:srs?|sras?|drs?|dras?|profs?|profas?|av|ex|obs|art|nº|\p{L})\.$/iu;

// Nothing marks the end of a spoken list, so the last item takes one sentence
// and whatever follows is regular text again.
function splitLastItem(segment) {
  for (const match of segment.matchAll(/[.!?…]+(?=\s+\p{Lu})/gu)) {
    const end = match.index + match[0].length;
    const item = segment.slice(0, end);
    if (ABBREVIATION_END.test(item)) continue;
    return { item, rest: segment.slice(end).trim() };
  }
  return { item: segment, rest: "" };
}

function formatExplicitList(input) {
  const markers = [...input.matchAll(LIST_MARKER)];
  if (markers.length < 2) return null;
  const prefix = input.slice(0, markers[0].index).trim();
  if (prefix && !prefix.endsWith(":")) return null;
  if (markers.some((marker, index) => marker[1].toLocaleLowerCase("pt-BR") !== ORDINALS[index])) {
    return null;
  }
  let rest = "";
  const items = markers.map((marker, index) => {
    const isLast = index + 1 === markers.length;
    const end = isLast ? input.length : markers[index + 1].index;
    let segment = input.slice(marker.index + marker[0].length, end);
    if (!isLast && !/[;,.]\s*(?:e\s*)?$/iu.test(segment)) {
      return "";
    }
    if (isLast) ({ item: segment, rest } = splitLastItem(segment));
    // The last item keeps its own final punctuation.
    const item = segment
      .trim()
      .replace(isLast ? /[;,]$/u : /[;,.]\s*(?:e\s*)?$/iu, "")
      .trim();
    if (!/[\p{L}\p{N}]/u.test(item)) return "";
    return item[0].toLocaleUpperCase("pt-BR") + item.slice(1);
  });
  if (items.some((item) => !item)) return null;
  const lines = items.map((item, index) => `${index + 1}. ${item}`);
  return `${prefix ? `${prefix}\n` : ""}${lines.join("\n")}${rest ? `\n\n${rest}` : ""}`;
}

function applyLightFastPath(input) {
  const corrected = input
    .replace(TIME_CORRECTION, (_match, _oldHour, newHour, newTime) => `${newHour} ${newTime}`)
    .replace(NUMBER_CORRECTION, (_match, _oldNumber, newNumber) => newNumber)
    .replace(DATE_CORRECTION, (_match, newWord) => newWord)
    .replace(NOUN_CORRECTION, (_match, _oldArticle, newArticle, newNoun) =>
      `${newArticle} ${newNoun}`);
  const withoutRepeat = corrected.replace(HESITANT_REPEAT, (_match, word) => word);
  const list = formatExplicitList(withoutRepeat);
  if (list && list !== input) return { text: list, reason: "fast-list" };
  if (withoutRepeat !== corrected) {
    return { text: withoutRepeat, reason: corrected === input ? "fast-repetition" : "fast-correction" };
  }
  if (corrected !== input) return { text: corrected, reason: "fast-correction" };

  // A trailing edit command is safe only when sentence boundaries identify
  // exactly which sentence to remove.
  const deleteLast = input.match(/^(.+[.!?])\s+([^.!?]+[.!?])\s*(?:apaga|apague) a última frase[.!?]?\s*$/iu);
  if (deleteLast) return { text: deleteLast[1].trim(), reason: "fast-command" };
  return null;
}

module.exports = { applyLightFastPath, formatExplicitList };

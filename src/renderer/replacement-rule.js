export function appendReplacementRule(rules, from, to) {
  const source = String(from ?? "").trim();
  const target = String(to ?? "").trim();
  if (!source || source.length > 120 || /\r|\n|=>/.test(source)) {
    throw new Error("Informe um trecho errado de até 120 caracteres, sem quebra de linha ou =>.");
  }
  if (target.length > 500 || /\r|\n/.test(target)) {
    throw new Error("O trecho correto pode ter até 500 caracteres em uma linha.");
  }
  if (source === target) {
    throw new Error("O trecho errado e o correto são iguais.");
  }
  if (rules.length >= 100) {
    throw new Error("Limite de 100 regras atingido.");
  }
  if (rules.some((rule) =>
    rule.from.toLocaleLowerCase("pt-BR") === source.toLocaleLowerCase("pt-BR"))) {
    throw new Error("Já existe uma regra para esse trecho. Edite-a em Configurações.");
  }
  return [...rules, { from: source, to: target }];
}

const EDGE_PUNCTUATION = /^["'(]+|["'),.;:!?…]+$/g;
const SENTENCE_END = /[.!?…]["')]*$/;

// The rule a correction asks for: the one short piece that changed, when what
// it became is a name or a technical term. Those are what the engine keeps
// getting wrong; swapping an ordinary word for another ("mais" by "mas") would
// spoil every dictation that uses it, so it is not suggested.
export function suggestRule(before, after) {
  const from = String(before ?? "").trim().split(/\s+/);
  const to = String(after ?? "").trim().split(/\s+/);
  const shortest = Math.min(from.length, to.length);
  let start = 0;
  while (start < shortest && from[start] === to[start]) start += 1;
  let end = 0;
  while (end < shortest - start && from.at(-1 - end) === to.at(-1 - end)) end += 1;
  const wrong = from.slice(start, from.length - end);
  const right = to.slice(start, to.length - end);
  if (!wrong.length || wrong.length > 4 || !right.length || right.length > 6) return null;

  const rule = {
    from: wrong.join(" ").replace(EDGE_PUNCTUATION, ""),
    to: right.join(" ").replace(EDGE_PUNCTUATION, ""),
  };
  if (!rule.from || !rule.to || rule.from === rule.to) return null;
  // The capital that opens a sentence does not make a name.
  const opensSentence = start === 0 || SENTENCE_END.test(to[start - 1]);
  const telling = opensSentence ? rule.to.slice(1) : rule.to;
  return /[\p{Lu}\d._/@#+&-]/u.test(telling) ? rule : null;
}

import test from "node:test";
import assert from "node:assert/strict";
import {
  countWords, dayKey, dayLabel, fold, formatClock, formatElapsed, plural, splitStatus,
} from "../src/renderer/format.js";

test("o relógio ganha a hora só quando precisa", () => {
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(7_900), "00:07");
  assert.equal(formatClock(760_000), "12:40");
  assert.equal(formatClock(3_729_000), "1:02:09");
  assert.equal(formatClock(-50), "00:00");
});

test("durações curtas têm uma casa e as longas viram minutos", () => {
  assert.equal(formatElapsed(3), "0,1 s");
  assert.equal(formatElapsed(840), "0,8 s");
  assert.equal(formatElapsed(9_960), "10 s");
  assert.equal(formatElapsed(14_200), "14 s");
  assert.equal(formatElapsed(59_700), "1 min 00 s");
  assert.equal(formatElapsed(125_000), "2 min 05 s");
});

test("os dias são contados no fuso do computador", () => {
  const now = new Date(2026, 11, 22, 0, 30).getTime();
  assert.equal(dayLabel(new Date(2026, 11, 22, 0, 5).getTime(), now), "Hoje");
  assert.equal(dayLabel(new Date(2026, 11, 21, 23, 50).getTime(), now), "Ontem");
  assert.equal(dayLabel(new Date(2026, 11, 14, 9, 0).getTime(), now), "Segunda-feira, 14 de dezembro");
  assert.match(dayLabel(new Date(2025, 0, 3, 9, 0).getTime(), now), /3 de janeiro de 2025/);
  assert.equal(dayLabel(0, now), "Sem data");
  assert.equal(dayKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("a virada do ano não perde o ontem", () => {
  const now = new Date(2027, 0, 1, 8, 0).getTime();
  assert.equal(dayLabel(new Date(2026, 11, 31, 22, 0).getTime(), now), "Ontem");
});

test("a busca ignora acento e maiúscula sem mudar o tamanho do texto", () => {
  assert.equal(fold("Reunião às 10h"), "reuniao as 10h");
  for (const text of ["Ação já", "naïve 👍 fim", "ÀÉÎÕÜ"]) assert.equal(fold(text).length, text.length);
});

test("plural e contagem de palavras", () => {
  assert.equal(plural(1, "ditado", "ditados"), "1 ditado");
  assert.equal(plural(0, "ditado", "ditados"), "0 ditados");
  assert.equal(plural(1200, "palavra", "palavras"), "1.200 palavras");
  assert.equal(countWords("  uma  frase\ncurta "), 3);
  assert.equal(countWords(""), 0);
});

test("a frase de status vira título e complemento", () => {
  const cases = [
    ["Pronto para gravar.", "Pronto para gravar", ""],
    ["Ouvindo…", "Ouvindo…", ""],
    ["Colagem enviada; confira o campo.", "Colagem enviada", "Confira o campo."],
    ["Não consegui colar; use Ctrl+V.", "Não consegui colar", "Use Ctrl+V."],
    ["Nada detectado. Fale algo.", "Nada detectado", "Fale algo."],
    [
      "Não consegui copiar: outro programa está usando a área de transferência. O texto está salvo; tente Copiar daqui a pouco.",
      "Não consegui copiar",
      "Outro programa está usando a área de transferência. O texto está salvo; tente Copiar daqui a pouco.",
    ],
    [
      "O microfone desconectou. Transcrevendo o que foi gravado…",
      "O microfone desconectou",
      "Transcrevendo o que foi gravado…",
    ],
    ["", "", ""],
  ];
  for (const [message, title, detail] of cases) assert.deepEqual(splitStatus(message), { title, detail });
});

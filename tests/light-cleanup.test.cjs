const assert = require("node:assert/strict");
const test = require("node:test");
const { applyLightFastPath } = require("../src/main/services/light-cleanup.cjs");

const clean = (text) => applyLightFastPath(text)?.text ?? text;

test("frase certa com palavra repetida entre orações fica como está", () => {
  for (const text of [
    "Eu falei com ela, ela disse que sim.",
    "Quando eu chamei ele, ele não veio.",
    "Falei com você, você esqueceu.",
    "Quem pagou fui eu, eu tenho o recibo.",
    "Não é o que eu preciso, preciso de outra coisa.",
    "É isso que eu quero, quero mesmo.",
  ]) {
    assert.equal(clean(text), text);
  }
});

test("hesitação no começo da frase continua saindo", () => {
  assert.equal(clean("Eu, eu acho que dá."), "Eu acho que dá.");
  assert.equal(clean("Ele ele falou que vem."), "Ele falou que vem.");
  assert.equal(clean("Ficou bom. Eu eu gostei."), "Ficou bom. Eu gostei.");
});

test("quer dizer que explica, e não corrige, fica como está", () => {
  for (const text of [
    "Isso muda o preço. Quer dizer, o cliente paga mais.",
    "Ele vendeu a casa, quer dizer, a mãe dele vendeu.",
    "Cancelei a reunião, quer dizer, a gente adiou.",
    "Atrasou o pagamento. Quer dizer, o banco não compensou ainda.",
    "Perdi o voo, quer dizer, o avião saiu antes.",
    "Ele tirou 10. Quer dizer, 2 pontos a mais que eu.",
    "Somos 5. Não, 6 com o motorista.",
    "Entrou em 2020. Quer dizer, 6 anos de empresa.",
    "Fica aberto das oito às dez. Não, às onze fecha.",
  ]) {
    assert.equal(clean(text), text);
  }
});

test("autocorreção sinalizada continua valendo", () => {
  for (const [input, expected] of [
    ["Vou mandar o contrato, quer dizer, a proposta.", "Vou mandar a proposta."],
    ["O orçamento é 200… não, 300 reais.", "O orçamento é 300 reais."],
    ["O orçamento é 200... não, 300 reais.", "O orçamento é 300 reais."],
    ["A reunião é às duas, não, às três.", "A reunião é às três."],
    ["A entrega é sexta, quer dizer, sábado.", "A entrega é sábado."],
  ]) {
    assert.equal(clean(input), expected);
  }
});

test("lista falada não engole o que vem depois do último item", () => {
  assert.equal(
    clean("Primeiro, revisa o contrato. Segundo, manda para o João. Depois me avisa e a gente marca."),
    "1. Revisa o contrato\n2. Manda para o João.\n\nDepois me avisa e a gente marca.",
  );
  assert.equal(
    clean("Primeiro: abre o terminal. Segundo: roda o build. Valeu!"),
    "1. Abre o terminal\n2. Roda o build.\n\nValeu!",
  );
  // The period of an abbreviation does not end the item.
  assert.equal(
    clean("Primeiro, liga o servidor. Segundo, chama o Dr. Carlos."),
    "1. Liga o servidor\n2. Chama o Dr. Carlos.",
  );
});

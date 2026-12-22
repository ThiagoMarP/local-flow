const assert = require("node:assert/strict");
const test = require("node:test");
const {
  PersonalizationService,
  normalizeReplacements,
  normalizeSnippets,
  resolvePersonalizationOptions,
} = require("../src/main/services/personalization-service.cjs");

test("substitui frases maiores primeiro sem cascata", () => {
  const service = new PersonalizationService();
  const result = service.applyReplacements(
    "Abra o Local Flow e depois abra o fluxo.",
    [
      { from: "local flow", to: "Local Flow" },
      { from: "flow", to: "fluxo" },
      { from: "fluxo", to: "pipeline" },
    ],
  );
  assert.equal(
    result.text,
    "Abra o Local Flow e depois abra o pipeline.",
  );
  assert.equal(result.applied, 2);
});

test("substituição pode remover uma expressão", () => {
  const service = new PersonalizationService();
  const result = service.applyReplacements("eu tipo vou enviar", [
    { from: "tipo", to: "" },
  ]);
  assert.equal(result.text, "eu vou enviar");
  assert.equal(result.applied, 1);
});

test("snippet preserva conteúdo multilinha", () => {
  const service = new PersonalizationService();
  const result = service.expandSnippets("adicione minha assinatura", [
    {
      trigger: "minha assinatura",
      expansion: "Atenciosamente,\nMarcos",
    },
  ]);
  assert.equal(
    result.text,
    "adicione Atenciosamente,\nMarcos",
  );
  assert.equal(result.applied, 1);
});

test("normalização limita e remove gatilhos duplicados", () => {
  assert.deepEqual(
    normalizeReplacements([
      { from: " Whisper ", to: "whisper.cpp" },
      { from: "whisper", to: "duplicado" },
    ]),
    [{ from: "Whisper", to: "whisper.cpp" }],
  );
  assert.deepEqual(
    normalizeSnippets([
      { trigger: " assinatura ", expansion: " A\nB " },
    ]),
    [{ trigger: "assinatura", expansion: "A\nB" }],
  );
});

test("opções do payload têm prioridade sobre configurações", () => {
  const options = resolvePersonalizationOptions(
    {
      writingProfile: "casual",
      replacements: [{ from: "a", to: "b" }],
    },
    {
      writingProfile: "professional",
      replacements: [],
      snippets: [{ trigger: "x", expansion: "y" }],
    },
  );
  assert.equal(options.writingProfile, "casual");
  assert.equal(options.replacements.length, 1);
  assert.equal(options.snippets.length, 1);
});

// O campo de teste das Configurações mostra exatamente o que o ditado faria:
// substituições primeiro, snippets depois (a revisão por IA fica de fora).
test("prévia aplica substituições e depois snippets", () => {
  const service = new PersonalizationService();
  const result = service.preview({
    text: "manda zap com minha assinatura",
    replacements: [{ from: "zap", to: "WhatsApp" }],
    snippets: [{ trigger: "minha assinatura", expansion: "Abraço,\nThiago" }],
  });
  assert.deepEqual(result, {
    text: "manda WhatsApp com Abraço,\nThiago",
    replacementsApplied: 1,
    snippetsExpanded: 1,
  });
});

test("prévia tolera entrada vazia ou inválida", () => {
  const service = new PersonalizationService();
  assert.deepEqual(service.preview({}), { text: "", replacementsApplied: 0, snippetsExpanded: 0 });
  assert.equal(service.preview({ text: "x".repeat(5000) }).text.length, 2000);
});

// Remover uma palavra no começo ou no fim deixava um espaço sobrando, que ia
// junto na colagem (achado pelo campo de teste das Configurações).
test("remover trecho nas pontas não deixa espaço sobrando", () => {
  const service = new PersonalizationService();
  const rules = [{ from: "tipo", to: "" }];
  assert.equal(service.applyReplacements("tipo manda agora", rules).text, "manda agora");
  assert.equal(service.applyReplacements("manda agora tipo", rules).text, "manda agora");
  assert.equal(service.applyReplacements("manda tipo agora", rules).text, "manda agora");
});

test("texto sem regra aplicável mantém pontuação e código intactos", () => {
  const service = new PersonalizationService();
  for (const text of [
    "Abre o .env e confere a chave.",
    "Usa o .NET 8 nesse projeto.",
    "Se a !== b, retorna null.",
  ]) {
    assert.equal(service.applyReplacements(text, []).text, text);
  }
  assert.equal(service.applyReplacements("oi , tudo bem ?", []).text, "oi, tudo bem?");
});

test("cifrão no texto da regra sai literal", () => {
  const service = new PersonalizationService();
  const expansion = "DO $$ BEGIN END $$; s/a/$&/ e $' e $`";
  assert.equal(
    service.expandSnippets("bloco sql", [{ trigger: "bloco sql", expansion }]).text,
    expansion,
  );
  assert.equal(
    service.applyReplacements("custa cifrão dez", [{ from: "cifrão", to: "$$" }]).text,
    "custa $$ dez",
  );
});

test("não duplica quando o texto já traz o resultado da regra", () => {
  const service = new PersonalizationService();
  for (const [text, from, to, expected, applied] of [
    ["Falei com Thiago Prado.", "Thiago", "Thiago Prado", "Falei com Thiago Prado.", 0],
    ["Falei com Thiago.", "Thiago", "Thiago Prado", "Falei com Thiago Prado.", 1],
    ["Uso next e Next.js.", "next", "Next.js", "Uso Next.js e Next.js.", 1],
    ["Manda um e-mail.", "mail", "e-mail", "Manda um e-mail.", 0],
  ]) {
    const result = service.applyReplacements(text, [{ from, to }]);
    assert.equal(result.text, expected);
    assert.equal(result.applied, applied, text);
  }
});

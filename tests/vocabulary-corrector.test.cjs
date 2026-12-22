const assert = require("node:assert/strict");
const test = require("node:test");
const { correctVocabulary } = require("../src/main/services/vocabulary-corrector.cjs");

const TERMS = [
  "Electron", "TypeScript", "Whisper", "Ollama", "Next.js", "GitHub", "Local Flow",
  "Supabase", "VS Code", "OpenAI", "macOS", "Flávio", "API", "C++", "kubectl",
  "Kubernetes", "PostgreSQL", "JavaScript", "WhatsApp",
];

function fix(text, terms = TERMS, options) {
  return correctVocabulary(text, terms, options);
}

test("corrige a grafia dos termos, inclusive quando saem em duas palavras", () => {
  for (const [input, expected, applied] of [
    ["usa type script com next js no git hub", "usa TypeScript com Next.js no GitHub", 3],
    ["o ollama roda junto com o electron", "o Ollama roda junto com o Electron", 2],
    ["Abre o local flow no vs code.", "Abre o Local Flow no VS Code.", 2],
    ["manda para o flavio, por favor", "manda para o Flávio, por favor", 1],
    ["a chave da open ai venceu", "a chave da OpenAI venceu", 1],
    ["testa (typescript), next-js e NEXT.JS!", "testa (TypeScript), Next.js e Next.js!", 3],
    ["roda c++ e chama a api", "roda C++ e chama a API", 2],
  ]) {
    assert.deepEqual(fix(input), { text: expected, applied }, input);
  }
});

test("não conta nem altera o que já está certo", () => {
  for (const text of [
    "Usa TypeScript, Next.js e Ollama.",
    "Kubectl aplica o arquivo.",
    "",
  ]) {
    assert.deepEqual(fix(text), { text, applied: 0 });
  }
  assert.deepEqual(correctVocabulary("usa type script", []), { text: "usa type script", applied: 0 });
  assert.deepEqual(correctVocabulary(undefined, undefined), { text: "", applied: 0 });
});

test("aproxima só termo longo, com uma letra errada no meio", () => {
  assert.equal(fix("escreve em typscript").text, "escreve em TypeScript");
  assert.equal(fix("abre o supabese").text, "abre o Supabase");
  assert.equal(fix("esse app em eletron").text, "esse app em Electron");
  for (const text of [
    "o elétron tem carga negativa", // palavra do português
    "sobe um kubernete", // só o plural
    "roda no olama", // termo curto demais para aproximar
    "usa o postgre", // mais de uma letra
    "gostei do ypescript", // primeira letra
  ]) {
    assert.deepEqual(fix(text), { text, applied: 0 });
  }
});

test("não troca o nome de uma pessoa pelo de outra", () => {
  const text = "A Cristiana chegou antes da Fernanda.";
  assert.deepEqual(fix(text, ["Cristina", "Fernando"]), { text, applied: 0 });
});

test("não mexe em endereço, e-mail, caminho, código nem dentro de palavra", () => {
  for (const text of [
    "Acessa https://github.com/typescript/typescript agora.",
    "O site é github.com e o outro é supabase.com.br.",
    "Escreve para contato@supabase.com hoje.",
    "Abre src/typescript/next.js/index e C:\\github\\ollama.",
    "Roda `type script` e `ollama run` no terminal.",
    "```\ntype script\ngithub\n```",
    "A flag é --typescript e a variável é typescript_config.",
    "Marca o @github nisso.",
    "Os githubs e as apis mudaram.",
  ]) {
    assert.deepEqual(fix(text), { text, applied: 0 });
  }
});

test("não junta palavras separadas por pontuação, artigo ou número", () => {
  for (const text of [
    "Escolhe o type, script fica para depois.",
    "Clica em next. Js é outro assunto.",
    "Escreve type\nscript embaixo.",
    "Baixei o llama 3 ontem.",
    "Salva no mac os arquivos do cliente.",
    "Deixa open aí para mim.",
  ]) {
    assert.deepEqual(fix(text), { text, applied: 0 });
  }
  const text = "Usei o gpt 4 vezes hoje.";
  assert.deepEqual(fix(text, ["GPT-4"]), { text, applied: 0 });
});

test("o texto das regras do usuário e o gatilho dos snippets ficam como estão", () => {
  assert.deepEqual(
    fix("usa typescript aqui", TERMS, { protectedTexts: ["typescript"] }),
    { text: "usa typescript aqui", applied: 0 },
  );
  assert.deepEqual(
    fix("cola meu Git Hub e abre o git hub", TERMS, { protectedTriggers: ["meu git hub"] }),
    { text: "cola meu Git Hub e abre o GitHub", applied: 1 },
  );
});

// Terms that are also everyday words, or that everyday words could be glued or
// bent into. None of the sentences below mentions a product.
const TRAPS = [
  "Cursor", "Linear", "Next", "Arc", "Meta", "Word", "Teams", "Drive", "Meet",
  "Claro", "Vivo", "Oi", "Tim", "Inter", "Neon", "Stone", "Extra", "Natura",
  "Rosa", "Clara", "Vitória", "Prado", "Rocha", "Leão", "Pena", "Costa",
  "Mercado Pago", "MercadoPago", "ContaAzul", "Conta Azul", "Banco Inter",
  "USA", "SAI", "PES", "COM", "SEM", "MAS", "DEU", "PIA", "LER", "FAZ",
  "Alexa", "Asana", "Adobe", "Oracle", "Ollama", "Amazon", "Notion", "Vercel",
  "Figma", "Slack", "Stripe", "React", "Docker", "macOS", "OpenAI", "iFood",
  "Obsidian", "Telegram", "Terraform", "Calendar", "Electron", "Instagram",
  "Planilha", "Contrato", "Orçamento", "Proposta", "Relatório", "Reunião",
  "Projeto", "Cliente", "Contador", "Atendimento", "Financeiro", "Marketing",
  "Cristina", "Fernando", "Primavera", "Document", "Analytics", "Whisper",
  "TypeScript", "GitHub", "Next.js", "Local Flow", "WhatsApp", "PostgreSQL",
  "Login", "Site", "App", "Code", "Flow", "Cloud", "Design", "Branch", "Pages",
];

const EVERYDAY = `
Bom dia, tudo bem com você?
Oi, sumido, como foi o fim de semana?
Me liga quando você chegar em casa.
Vou atrasar uns dez minutos, pode começar sem mim.
Você consegue me mandar o contrato ainda hoje?
Não, espera, deixa eu ver a agenda primeiro.
A reunião ficou para sexta, às três da tarde.
O cliente pediu um orçamento novo com desconto.
Passa na padaria e compra pão, leite e café.
Hoje eu não vou conseguir ir, desculpa.
Fica claro que o prazo não vai dar.
O show foi ao vivo e a plateia adorou.
A meta do mês é fechar três vendas.
Move o cursor para o canto da tela.
O cursor do mouse sumiu de novo.
O crescimento foi linear durante o ano.
Desenha um arco e uma linha linear no quadro.
Clica no next e depois em salvar.
Qual é a next etapa do projeto?
Ele usa óculos desde pequeno.
Ela usa o carro todo dia para ir trabalhar.
Sai mais cedo para não pegar trânsito.
Meus pés estão doendo de tanto andar.
Deixa a louça na pia que eu lavo depois.
Vou ler o relatório com calma amanhã.
Faz o que você achar melhor.
Deu certo, pode ficar tranquilo.
A conta azul é a de luz, a branca é a de água.
O mercado pago pelo governo foi maior.
Fui ao mercado, pago no débito e volto.
O banco inter alia as duas propostas.
Abre a porta e fecha a janela, por favor.
Comprei uma rosa para a minha mãe.
A água estava clara e gelada.
Foi uma vitória importante para o time.
O leão fugiu do zoológico no filme.
Que pena que você não pôde vir.
A costa do Nordeste é linda.
Sentamos na rocha para ver o mar.
O prado estava verde depois da chuva.
Essa pedra é um neon brilhante.
Cobraram uma taxa extra na conta.
Ela faz tudo com a maior naturalidade.
A lexa que eu falei é outra coisa.
O telegrama chegou com a notícia.
A obsidiana é uma pedra preta e brilhante.
O elétron gira em volta do núcleo.
O calendário novo já está na parede.
Anota no documento o que ficou decidido.
A primavera começa em setembro.
A Cristiana e a Fernanda vão juntas.
O contador mandou a guia do imposto.
O atendimento daquela loja é ótimo.
Preciso falar com o financeiro sobre o boleto.
O marketing pediu mais duas semanas.
Atualiza a planilha e me avisa.
A proposta está boa, mas falta o prazo.
O relatório tem quarenta páginas.
Assina o contrato e devolve para mim.
Manda o projeto por e-mail, por favor.
Faz o login e abre a tela inicial.
O site caiu de novo ontem à noite.
Esse app é muito lento no meu celular.
O código está quebrado desde ontem.
Muda o design do botão, ficou estranho.
Cria uma branch nova e sobe o ajuste.
Salva tudo na cloud antes de desligar.
Entrei no flow e nem vi o tempo passar.
As pages do livro estão rasgadas.
Abre o word e escreve uma carta.
Os teams vão se falar amanhã.
Faz um meet rápido depois do almoço.
Coloca no drive e me dá acesso.
Muito, muito obrigado pela ajuda.
Ficou muito muito bom, parabéns.
Quer dizer, eu acho que dá, mas não prometo.
Falei com ela, ela disse que sim.
Quando eu cheguei, ele já tinha saído.
Paguei R$ 1.250,90 no conserto do carro.
São duzentos reais por mês, sem taxa.
O telefone dela é 98765-4321.
Me encontra às 14:30 na entrada do shopping.
O ônibus sai às 7h15 e chega às 9h.
Faltam 15 dias para as férias.
Tira 10% e me passa o valor final.
A temperatura caiu para 5 graus.
O jogo terminou dois a um.
Nasceu com três quilos e duzentos.
O prazo venceu no dia 15/03.
Preciso de cinco cópias até quinta.
Primeiro a gente almoça, depois resolve isso.
Segunda eu não posso, terça sim.
Coloca o lixo para fora antes de dormir.
A chave está embaixo do tapete.
Esqueci a senha do banco outra vez.
O médico pediu um exame de sangue.
Minha avó faz o melhor bolo do mundo.
O cachorro comeu o meu chinelo.
Vamos marcar um churrasco no domingo.
Você viu a notícia de hoje cedo?
Não gostei do final do filme.
A música estava alta demais.
Preciso trocar o pneu do carro.
O avião pousou com uma hora de atraso.
Reserva uma mesa para seis pessoas.
O garçom trouxe o pedido errado.
A farmácia fecha às dez.
Compra ração para o gato.
O elevador está em manutenção.
O vizinho reclamou do barulho.
Paga o aluguel até o dia cinco.
A internet está caindo toda hora.
Reinicia o roteador e tenta de novo.
O computador travou no meio da apresentação.
Troca a bateria do controle remoto.
O arquivo está na pasta de projetos.
Apaga esse trecho e escreve de novo.
O botão de salvar não funciona.
A tela fica branca quando eu abro.
Roda os testes antes de subir.
O servidor caiu durante a madrugada.
Faz uma cópia do banco de dados.
Põe um título maior nessa página.
O menu lateral está desalinhado.
A lista precisa estar em ordem alfabética.
Revisa o texto e corrige a pontuação.
Resume isso em três frases.
Escreve um e-mail pedindo mais prazo.
Responde que eu confirmo amanhã.
Agradece e diz que vamos analisar.
Não quero falar sobre esse assunto.
Sem problema, a gente resolve depois.
Nem eu sei direito o que aconteceu.
Ele nunca chega na hora.
Ninguém avisou que era feriado.
Tenho certeza de que vai dar certo.
Se chover, a gente cancela.
Talvez eu passe aí mais tarde.
Deixa aí em cima da mesa.
Vem cá, olha isso aqui.
Senta e espera a sua vez.
A fila estava enorme no cartório.
O juiz marcou a audiência para maio.
A escola mandou um bilhete.
Meu filho tirou nota dez em matemática.
A professora elogiou a turma.
O curso começa na primeira semana de março.
Estuda um pouco por dia e vai longe.
A vaga exige experiência e inglês.
Mandei o currículo ontem à noite.
A entrevista foi melhor do que eu esperava.
O chefe aprovou as minhas férias.
Vamos dividir a conta em quatro.
Guarda o recibo para o reembolso.
O frete ficou mais caro que o produto.
A encomenda chegou amassada.
Quero trocar por um tamanho maior.
Essa camisa azul combina com a calça.
O tempo virou de repente.
Que saudade da praia e do mar.
Boa noite, até amanhã.
`.trim().split("\n");

test("nenhum falso positivo em frases do dia a dia", () => {
  assert.ok(EVERYDAY.length >= 150, `só ${EVERYDAY.length} frases`);
  assert.ok(TRAPS.length <= 100, "a lista precisa caber no limite do vocabulário");
  for (const sentence of EVERYDAY) {
    for (const text of [sentence, sentence.toLowerCase()]) {
      assert.deepEqual(correctVocabulary(text, TRAPS), { text, applied: 0 });
    }
  }
});

// The word lists cannot be complete, so prove the rule itself: every word of the
// corpus becomes a capitalized term and the corpus must still come out intact.
test("palavra comum como termo nunca vira maiúscula no meio da frase", () => {
  const words = [...new Set(
    EVERYDAY.join(" ").toLowerCase().match(/[\p{L}]{3,}/gu),
  )].map((word) => word[0].toUpperCase() + word.slice(1));
  assert.ok(words.length > 500);
  const text = EVERYDAY.join("\n").toLowerCase();
  for (let index = 0; index < words.length; index += 100) {
    assert.deepEqual(
      correctVocabulary(text, words.slice(index, index + 100)),
      { text, applied: 0 },
    );
  }
});

test("ditado longo com vocabulário cheio leva poucos milissegundos", () => {
  const text = `${EVERYDAY.join(" ")} usa type script`;
  const startedAt = performance.now();
  const result = correctVocabulary(text, TRAPS);
  assert.ok(performance.now() - startedAt < 200);
  assert.equal(result.applied, 1);
  assert.ok(result.text.endsWith("usa TypeScript"));
});

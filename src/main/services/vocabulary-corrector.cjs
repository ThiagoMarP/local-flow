const { rulePattern } = require("./personalization-service.cjs");

// Whisper receives the vocabulary as a prompt; Parakeet has no such input. This
// fixes the spelling of those terms in the finished text, for every engine:
// "type script" -> "TypeScript", "next js" -> "Next.js". It would rather miss a
// term than touch a sentence that was already right.

const MIN_TERM_LENGTH = 3;
const MIN_JOINED_LENGTH = 5;
const MIN_FUZZY_LENGTH = 8;
const MAX_WINDOW = 5;
const MAX_TERMS = 100;

// Terms equal to an everyday word are left alone: nothing in the text says
// whether "cursor" is the editor or the mouse pointer. Portuguese function
// words are apart because they also never glue to a neighbour: "o llama" is not
// "Ollama" and "no mac os arquivos" is not "macOS".
const PORTUGUESE_FUNCTION_WORDS = wordSet(`
  a o as os um uma uns umas de do da dos das em no na nos nas num numa ao aos
  por pelo pela pelos pelas para pra pro pras pros com sem sob sobre entre ate
  desde contra e ou mas nem que se porque pois quando como onde quem qual quais
  cujo quanto eu tu ele ela eles elas nos vos voce voces me te lhe lhes mim ti
  si meu minha meus minhas teu tua seu sua seus suas nosso nossa esse essa isso
  este esta isto aquele aquela aquilo ja la ca ali aqui so nao sim eh ta to
  ser sou somos sao era foi fui ha vai vou vao tem tinha ter dar da de ver vi
  ir ia ne
`);
const PORTUGUESE_WORDS = wordSet(`
  abre abrir acao acho agenda agora agua ainda ajuda ajuste alerta algo alguem
  alma alta alto alvo ama amanha amigo amor ano antes aplicativo apoio
  apenas area arco areia arquivo arte assunto ativo ato atlas audio aula
  aurora auto aviso azul baixa baixo banco banda bar barra base bateria beleza
  bem bloco boa boca bola bolsa bom bonito branca branco brasil brava bravo
  brilho busca cabo cabeca cada cadeia caixa calma camada camera caminho campo
  campos canal canto capa cara carga caro carro carta carteira casa caso causa
  cedo celular central centro certo ceu chama chave cheio cidade cima claro
  clara clareza classe cliente coelho coisa cola coluna comando comeco compra
  computador conta contas conteudo contexto contrato controle copa cor coracao
  corpo correio corte costa costas credito cruz cubo cultura curso cursor custo
  dado dados data debito dedo delta demais depois desenho desk dia dias digital
  dinheiro direto disco distancia doce documento dois dona dono duas dupla duvida
  eco editor efeito eixo email empresa energia entrada equipe erro escala escola
  escuro espaco especial espelho espera estado estrela estudo etapa evento exame
  exemplo extra fabrica faca face facil fala falta familia fato favor fe fechado
  feira ferramenta festa ficha fila filho fim final fio flor flora fluxo fogo
  foco folha fonte forma formato forte foto frente frete frio frota funcao fundo
  futuro ganho gato geral gerente global globo gol gosto graca grande grao grupo
  guarda guia historia hoje homem hora hoje horizonte ideia igual imagem inicio
  inter interno internet janela jeito jogo joia jornada junto justo lado
  lago lar leao legal leite lembrete letra leve lima limite linda linear lindo
  linha lista livre livro local loja longe lote lua lucro lugar luz macro mae
  mais mal mao mapa mar marca marco margem mata matriz meia meio melhor
  memoria menor menos mensagem mente menu mercado mes mesa mesmo meta meta metro
  modelo modo moeda momento monitor morro motor movimento muito mundo musica
  nada natura natureza negocio neon neve ninguem nivel noite nome norte
  nota noticia nova nove novo numero nunca nuvem obra oi oito onda
  ontem opcao ordem outro ouro pacote padrao pagina pago pagamento pai painel
  palavra pao papel par parada parte passo pasta pata paz pe peca pedra pedido
  pena pequeno perfil perto pessoa pessoas piloto pinto placa plano planta
  plataforma pode ponte ponto porta porto posto pouco prado praia prata pratica
  prazo preco preciso presente primeira primeiro prisma processo produto
  programa projeto pronto proposta prova quadro qualquer quarta quarto quase
  quatro quero quinta radar radio raio raiz ramos rapido real recado receita
  recurso rede regra reino relatorio relogio resposta resto resumo reta reuniao
  revista rio risco ritmo rocha roda rosa rota roteiro roupa rua sabado saida
  sala saldo saude segunda segundo seguro seis semana sempre senha serra servico
  servidor sete setor sexta simples sinal sistema site sol solo som sorte suporte
  tabela tal talvez tambem tarde tarefa taxa tecla tela telefone tema tempo terca
  terra teste texto tim tipo titulo tocha todo todos toque torre total trabalho
  traco treino tres trilha tudo turma unico util valor vaga vale vamos vara
  velho venda vendas vento verao verde verdade vermelho vez via viagem vida video
  vila visao vista vitoria viva vivo volta voo voz zero zona
  anexo aluno aluguel amostra apelido apostila armario assinatura ata atalho
  atestado bairro balanco balcao bilhete boleto brinde bug cadastro calculo
  caderno caneta cardapio cartao catalogo cartorio cobranca codigo colega
  comissao comprovante concurso condominio conselho consulta consultor contador
  convite copia corretor credor curriculo deposito despesa diretor diretoria
  doutor doutora encomenda endereco ensaio entrega escritorio estagio estoque
  etiqueta extrato farmacia fatura ferias feriado filial financas fornecedor
  frase garantia gravacao greve igreja imposto imovel indice instrutor juros
  laudo lanche legenda loteria manual maquina matricula medico mercadoria moto
  motorista multa negociacao oferta oficina orcamento orgao padaria parceiro
  parecer parcela passagem patrao pauta pesquisa planilha pneu policia politica
  portal pos premio prefeitura processo professor professora promocao publico
  recibo rascunho reforma registro remessa renda reserva restaurante retorno
  salario secretaria sindico socio solicitacao tesouro tributo troca usuario
  veiculo viaduto vistoria vizinho
  asa boi bis cai caiu cor dei deu diz disse dor dou fala faz fazer fez foge
  fome fora gas ido iria lei leia ler leu lia liga li manda mel mil nua ova ovo
  parar passa pega pego pia por pos pre puro quer quis rei ria rir roi rol sabe
  sai sair sal sei senta sul tia tio tira toma usa usam usar uso usou uva vem
  vende vim zoo olha olho acha usei falar falou meu ruim seja sera seria pensa
  gera ganha pagar pago paga podia puxa quis roda toca topa trata vira visa
`);
const ENGLISH_WORDS = wordSet(`
  able about account action active after agent air all and any app apps arc
  arrow art ask atom back base beta big bit block blog board body bolt book bot
  box branch bridge browser bubble bug build bus business button call canvas
  card care cart case cash chain change channel charge chart chat check child
  circle clean clear click client clip clock close cloud code coin color comet
  commit common company compass content control cookie copy core course craft
  crew cross current custom cut dark dash data date day debug deep default
  deploy design desk dev develop direct doc docs done door down draft dream
  drive drop edge edit editor engine enter event every express eye face fast
  field file fire first flag flash flex flow focus folder font food for form
  forge form frame free fresh from front full fusion game gate gear get give
  glass global go gold good grade graph gray great green grid group guide hand
  happy hard head health heart help here hero high home hook host hot house how
  hub icon idea image impact in index info input inside issue item job join
  jump just keep key kid kind king kit lab label lake land last launch layer
  lead leap learn left lens less level library life lift light like line linear
  link list live load lock log login long look loop love machine mail main make
  map mark market master match max media meet menu merge mesh message mind mini
  mint mirror mode model money moon more motion mouse move music name native
  nest net network new news next night node note notes now nova ocean of off
  office on one open option orange orbit order other out over pack page pages
  paint pair palm panel paper park part pass past path pay peer people phone
  pick pilot pin pipe pitch pixel place plain plan plant play player plug plus
  point pool pop port post power press price prime print pro product profile
  project prompt proof public pull pulse pure push query quest quick rail rain
  range rate raw ray reach read ready real record red release remote render
  report request rest review ride right ring rise river road robot rocket role
  room root round route row run rust safe sale sales save scale scan scene
  school scope score screen script search see seed self send sense server set
  shape share sheet sheets shell shift ship shop short show side sign signal
  simple site size sketch sky smart snap snow social soft solid sound source
  space spark speed spin split spot spring sprint square stack staff stage star
  start state status step stone stop storage store storm story stream street
  string strong studio style summer sun super support surface swift switch sync
  system table tag talk target task team teams tech term test text the thing
  thread ticket time tip to token tone tool tools top torch touch tour track
  trade trail train tree trend trust type unity up update user value vector
  version video view vision voice wall watch water wave way web week white whole
  wide wild win wind window wing wire word words work workflow world yes you
  zap zero zone zoom
`);

// No word list is ever complete, so a plain term spelled like Portuguese
// ("Primavera", "Boleto") is assumed to be an ordinary word. These product names
// look Portuguese too and are the exceptions.
const PRODUCT_NAMES = wordSet(`
  adobe airtable alexa apache asana canva chrome claude cloudflare elementor
  excel figma firebase gemini grafana hostinger instagram laravel lovable omie oracle
  postgres premiere redis salesforce selenium shopee supabase telegram ubuntu
  vercel vite zapier
`);

// Productive endings: a lowercase word with one of these is ordinary prose even
// when it is not in the lists above.
const PORTUGUESE_ENDING =
  /(?:c[ao]o|coes|mente|[aei]ndo|[ai]d[ao]s?|dades?|[ai]vel|inh[ao]s?|eir[ao]s?|is[mt][ao]s?|agem|ari[ao]s?|os[ao]s?|[ae]ncia|mentos?|turas?|ezas?|logia|grafia|ic[ao]s?)$/;

const MARKS = /[\u0300-\u036f]/;

const OPENING = "([{\"'“‘«*";
const CLOSING = ".,;:!?…)]}\"'”’»*";

function wordSet(source) {
  return new Set(source.trim().split(/\s+/));
}

function normalizeTerm(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\s.\-]/g, "");
}

const hasAccent = (value) => MARKS.test(value.normalize("NFD"));

function splitWords(value) {
  return value.split(/[\s.\-]+/).map(normalizeTerm).filter(Boolean);
}

const isPortuguese = (word) =>
  PORTUGUESE_FUNCTION_WORDS.has(word) || PORTUGUESE_WORDS.has(word);

function isCommonPhrase(words) {
  return words.every(isPortuguese) || words.every((word) => ENGLISH_WORDS.has(word));
}

// Letters and clusters Portuguese does not use rule a word out: "Ollama" (ll),
// "Docker" (k), "Electron" (final n), "Stripe" (initial st), "Terraform" (rm).
// Loanwords in "ing" ("marketing", "shopping") are everyday words as well.
function looksPortuguese(key) {
  return /ing$/.test(key) || /^[a-z]+$/.test(key) &&
    !/[kwy]|([bcdfghjlmnpqtvxz])\1|th|sh|ph|gh|[^aeiou]{4}/.test(key) &&
    !/^s[^aeiou]/.test(key) &&
    /(?:[aeiou]|[aeiou][lmrsz]|ns)$/.test(key);
}

// Capitals inside the word, digits or punctuation ("GitHub", "GPT4", "Next.js")
// mark a brand. "Flavio" and "Supabase" look like any other word.
function hasDistinctShape(term) {
  return /\p{L}\p{Lu}|[\d.]/u.test(term);
}

function compileTerms(vocabulary) {
  const exact = new Map();
  const fuzzy = [];
  for (const item of (Array.isArray(vocabulary) ? vocabulary : []).slice(0, MAX_TERMS)) {
    const term = String(item ?? "").trim();
    const key = normalizeTerm(term);
    const words = splitWords(term);
    if (key.length < MIN_TERM_LENGTH || !/\p{L}/u.test(key) || exact.has(key)) continue;
    const distinct = hasDistinctShape(term);
    if (isPortuguese(key) || ENGLISH_WORDS.has(key) || isCommonPhrase(words)) continue;
    const plain = !distinct && words.length === 1;
    // "Flávio" still fixes "flavio": a missing accent is a real spelling error.
    const onlyMissingAccent = plain && hasAccent(term);
    if (
      plain && !onlyMissingAccent && !PRODUCT_NAMES.has(key) &&
      (PORTUGUESE_ENDING.test(key) || looksPortuguese(key))
    ) {
      continue;
    }
    const entry = { term, key, words, distinct, onlyMissingAccent };
    exact.set(key, entry);
    if (key.length >= MIN_FUZZY_LENGTH && words.length === 1 && !onlyMissingAccent) fuzzy.push(entry);
  }
  return { exact, fuzzy };
}

// Code spans, text written by the user's own replacement rules and snippet
// triggers are never rewritten.
function protectedRanges(text, protectedTexts, protectedTriggers) {
  const patterns = [
    /```[\s\S]*?(?:```|$)|`[^`\n]*`/g,
    ...protectedTexts.map((value) => new RegExp(rulePattern(value).source, "gu")),
    ...protectedTriggers.map((value) => rulePattern(value)),
  ];
  return patterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]));
}

function tokenize(text, ranges) {
  return [...text.matchAll(/\S+/g)].map((match) => {
    const raw = match[0];
    let from = 0;
    let to = raw.length;
    while (from < to && OPENING.includes(raw[from])) from += 1;
    while (to > from && CLOSING.includes(raw[to - 1])) to -= 1;
    const core = raw.slice(from, to);
    const start = match.index + from;
    const end = match.index + to;
    // The whole core has to be a plain word, so addresses ("github.com/x"),
    // paths, e-mails, handles, flags and identifiers never match.
    const opaque =
      !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}.+#-]*$/u.test(core) ||
      ranges.some(([left, right]) => start < right && end > left);
    return {
      core,
      start,
      end,
      opaque,
      key: opaque ? "" : normalizeTerm(core),
      opened: from > 0,
      closed: to < raw.length,
    };
  });
}

function canJoin(text, tokens, first, last) {
  for (let index = first; index <= last; index += 1) {
    const token = tokens[index];
    if (token.opaque) return false;
    if (index < last && token.closed) return false;
    if (index > first && token.opened) return false;
    if (index > first && !/^[ \t]+$/.test(text.slice(tokens[index - 1].end, token.start))) {
      return false;
    }
  }
  return true;
}

function matchesExactly(entry, tokens) {
  const words = tokens.flatMap((token) => splitWords(token.core));
  // An accent the term does not have means the engine wrote a Portuguese word:
  // "deixa open aí" is not "OpenAI", and "pés" is not "PES".
  if (
    (words.length > 1 || entry.key.length < 6) &&
    !hasAccent(entry.term) &&
    tokens.some((token) => hasAccent(token.core))
  ) {
    return false;
  }
  if (entry.onlyMissingAccent) {
    return tokens.length === 1 && !hasAccent(tokens[0].core);
  }
  if (words.length === 1) return true;
  if (tokens.length > 1) {
    // "no mac os arquivos", "usei o gpt 4 vezes": the edge word may belong to
    // the rest of the sentence.
    if (PORTUGUESE_FUNCTION_WORDS.has(words[0])) return false;
    if (PORTUGUESE_FUNCTION_WORDS.has(words.at(-1))) return false;
    if (words.some((word) => /^\d+$/.test(word))) return false;
  }
  if (words.join(" ") === entry.words.join(" ")) return true;
  if (entry.key.length < MIN_JOINED_LENGTH) return false;
  return !words.some((word) => PORTUGUESE_FUNCTION_WORDS.has(word)) &&
    !words.every(isPortuguese);
}

// Position of the single edit between two keys, or -1 when they differ by more.
function singleEditIndex(left, right) {
  if (Math.abs(left.length - right.length) > 1) return -1;
  let index = 0;
  while (index < left.length && left[index] === right[index]) index += 1;
  const leftRest = left.slice(index + (left.length >= right.length ? 1 : 0));
  const rightRest = right.slice(index + (right.length >= left.length ? 1 : 0));
  return leftRest === rightRest ? index : -1;
}

function findFuzzy(token, fuzzy) {
  const { core, key } = token;
  if (key.length < MIN_FUZZY_LENGTH - 1 || /\d/.test(key)) return null;
  if (isPortuguese(key) || ENGLISH_WORDS.has(key) || PORTUGUESE_ENDING.test(key)) return null;
  // "elétron" is a word of its own, not a typo of "Electron".
  if (hasAccent(core)) return null;
  let found = null;
  for (const entry of fuzzy) {
    if (entry.key[0] !== key[0] || /\d/.test(entry.key)) continue;
    // A capitalized neighbour may be another person: "Cristiana", "Cristina".
    if (!entry.distinct && /^\p{Lu}/u.test(core)) continue;
    const index = singleEditIndex(key, entry.key);
    // The last two letters carry plural, gender and verb endings.
    if (index < 1 || index >= Math.min(key.length, entry.key.length) - 2) continue;
    if (found) return null;
    found = entry;
  }
  return found;
}

// "Kubectl" opening a sentence is right even when the term is "kubectl".
function isSentenceCase(core, term) {
  return /^\p{Ll}+$/u.test(term) && core === term[0].toUpperCase() + term.slice(1);
}

function correctVocabulary(
  text,
  vocabulary,
  { protectedTexts = [], protectedTriggers = [] } = {},
) {
  const input = String(text || "");
  const { exact, fuzzy } = compileTerms(vocabulary);
  if (!input || exact.size === 0) return { text: input, applied: 0 };

  const ranges = protectedRanges(
    input,
    protectedTexts.filter(Boolean),
    protectedTriggers.filter(Boolean),
  );
  const tokens = tokenize(input, ranges);
  let output = "";
  let cursor = 0;
  let applied = 0;
  for (let first = 0; first < tokens.length; first += 1) {
    let entry = null;
    let last = Math.min(tokens.length, first + MAX_WINDOW) - 1;
    for (; last >= first; last -= 1) {
      if (!canJoin(input, tokens, first, last)) continue;
      const window = tokens.slice(first, last + 1);
      const candidate = exact.get(window.map((token) => token.key).join(""));
      if (candidate && matchesExactly(candidate, window)) {
        entry = candidate;
        break;
      }
    }
    if (!entry && !tokens[first].opaque) {
      entry = findFuzzy(tokens[first], fuzzy);
      last = first;
    }
    if (!entry) continue;
    const { start } = tokens[first];
    const { end } = tokens[last];
    const current = input.slice(start, end);
    if (current !== entry.term && !isSentenceCase(current, entry.term)) {
      output += input.slice(cursor, start) + entry.term;
      cursor = end;
      applied += 1;
    }
    first = last;
  }
  return { text: output + input.slice(cursor), applied };
}

module.exports = { correctVocabulary };

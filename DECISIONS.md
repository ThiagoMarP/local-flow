# Registro de decisões

## 2026-06-23 — Produto local primeiro

O produto funcionará offline depois do download dos modelos. A privacidade e a ausência de limites de palavras têm prioridade sobre sincronização ou recursos de nuvem.

## 2026-06-23 — Electron no primeiro ciclo

Electron foi escolhido para validar rapidamente microfone, atalhos globais e interface. Uma migração futura para Tauri só será considerada depois de medir consumo e estabilidade do produto funcional.

## 2026-06-23 — whisper.cpp como mecanismo inicial

O `whisper.cpp` oferece binário nativo, quantização e execução em CPU. A linha de base será medida em CPU. Vulkan será avaliado separadamente para a Radeon 890M após a instalação de uma cadeia de compilação adequada.

## 2026-06-23 — Benchmark antes da interface

Nenhuma decisão visual ou integração complexa deve esconder um problema de precisão ou latência. O modelo padrão será escolhido com amostras reais antes da construção do aplicativo.

## 2026-06-23 — Áudio efêmero

Áudios do uso normal serão temporários e apagados depois da transcrição. As amostras da pasta de benchmark são uma exceção explícita e controlada pelo usuário.

## 2026-06-23 — Perfis de modelo

O aplicativo oferecerá três perfis:

- rápido: `small-q5_1`;
- padrão: `medium-q5_0`;
- precisão: `large-v3-turbo-q5_0`.

O Medium será o padrão inicial por equilibrar precisão e latência. O usuário poderá trocar o perfil sem alterar a arquitetura.

## 2026-06-23 — Vocabulário como contexto

O dicionário pessoal será convertido em um prompt inicial do Whisper. O benchmark mostrou que isso corrige termos como `Ollama` mesmo no modelo Small.

## 2026-06-23 — CPU primeiro

O MVP usará CPU com até 24 threads. Vulkan pode reduzir latência na Radeon 890M, mas exige uma cadeia de compilação adicional. Essa otimização será avaliada depois do pipeline funcional.

## 2026-06-23 — Captura no renderer, transcrição no processo principal

O renderer captura e converte o microfone para WAV PCM de 16 kHz. O processo principal valida o arquivo, executa o `whisper.cpp`, controla arquivos temporários e escreve no clipboard. A ponte expõe apenas operações específicas por `contextBridge`.

## 2026-06-23 — Janela persistente e bandeja

A partir da Fase 3, fechar o painel principal ocultará a janela em vez de encerrar o aplicativo. O encerramento explícito ficará disponível na bandeja do sistema.

## 2026-06-23 — Cápsula somente visual

A cápsula não recebe foco nem eventos do mouse. Sua função é representar o estado da gravação sem interromper o aplicativo em que o usuário está trabalhando. Interações e configurações permanecem no painel principal.

## 2026-06-23 — Estado centralizado no processo principal

O painel publica um contrato restrito de estado. O processo principal normaliza esse conteúdo e o encaminha para a cápsula. Isso permite que o atalho global da Fase 4 reutilize a mesma interface sem acoplamento direto entre janelas.

## 2026-06-23 — Atalho em modo alternar

O atalho inicial será `Ctrl+Shift+Espaço`: um toque inicia e o segundo encerra. `Ctrl+Alt+Espaço` foi testado, mas já estava ocupado no Windows. O modo pressionar/soltar exigirá hook de teclado nativo e fica como evolução.

## 2026-06-23 — Auxiliar Windows persistente

Captura de janela, retorno de foco e colagem são executados por um processo PowerShell local persistente com chamadas diretas ao `user32.dll`. Isso evita dependências nativas externas e reduz a latência de inicialização.

## 2026-06-23 — Configuração local versionada

As preferências ficam em `settings.json` dentro de `userData`. Toda
leitura passa por normalização de schema, atualizações são parciais e a
gravação usa arquivo temporário seguido de renomeação. Um arquivo
inválido é preservado como backup e substituído pelos padrões.

## 2026-06-23 — Logs sem conteúdo do usuário

Logs são JSONL locais e registram apenas metadados operacionais.
Áudio, transcrição, clipboard, vocabulário e campos equivalentes são
redigidos. Crash reports permanecem locais e não são enviados.

## 2026-06-23 — Cápsula carregada sob demanda

No uso normal, o renderer da cápsula só é criado quando o estado deixa
de ser ocioso. Isso reduz o consumo em repouso sem alterar a experiência
durante o ditado. Os testes automatizados mantêm criação imediata para
validar foco, posição e renderização.

## 2026-06-24 — Ollama opcional e literal por padrão

A revisão por LLM não participa do caminho obrigatório. O modo literal
não consulta o Ollama e continua sendo o padrão. Os modos limpo e
inteligente usam `qwen2.5:3b`; o 7B fica disponível para quem aceitar
maior latência e consumo.

## 2026-06-24 — Fallback como resultado válido

Uma falha de rede local, timeout, JSON inválido ou resposta que altere
tokens protegidos não gera erro de transcrição. O pipeline entrega o
texto do Whisper e registra somente o motivo técnico do fallback.

## 2026-06-24 — Revisão conservadora de conteúdo

Números, horários, URLs, e-mails e objetos introduzidos por artigos ou
determinantes devem permanecer explícitos. Essa regra rejeitou uma
revisão real que substituiu “atualizar a proposta” por “atualizá-lo”.
Para este produto, preservar intenção é mais importante do que aplicar
toda revisão produzida pelo modelo.

## 2026-06-24 — Personalização determinística ao redor do LLM

Substituições são aplicadas antes da revisão para corrigir erros
recorrentes do Whisper. Snippets são aplicados depois da revisão para
que seu conteúdo exato nunca seja reescrito pelo Ollama.

## 2026-06-24 — Regras sem cascata

Substituições e snippets usam marcadores internos temporários. Assim,
o resultado de uma regra não dispara uma segunda regra na mesma
execução. Frases maiores são avaliadas primeiro para evitar que uma
regra curta consuma parte de uma expressão mais específica.

## 2026-06-24 — Perfil de escrita como orientação opcional

Os perfis neutro, conciso, profissional e casual alteram apenas a
instrução enviada nos modos limpo e inteligente. O modo literal não
inicia o Ollama, mas continua aplicando substituições e snippets.

## 2026-06-24 — Empacotamento com modelos sob demanda

O instalador NSIS empacota o aplicativo em `app.asar` e leva apenas o
mecanismo `whisper.cpp` necessário como `extraResources`. Os modelos,
que somam mais de 1,2 GB e evoluem de forma independente, ficam fora do
instalador e são baixados pelo assistente na primeira execução. Eles
moram em uma pasta gravável de dados do usuário, preservada entre
atualizações. O serviço `app-paths.cjs` é a única fonte de verdade dos
caminhos em desenvolvimento e em produção, evitando que `__dirname`
dentro do asar quebre a localização de binários e modelos.

## 2026-11-05 — Microfone aberto na pressão de Ctrl+Win

Abrir o microfone leva de 150 a 450 ms no Windows, e o gesto de segurar
espera 220 ms antes de começar. Somados, as primeiras palavras se
perdiam. Agora a pressão de Ctrl+Win já abre o microfone, antes de o
gesto ser conhecido, e os últimos 500 ms ouvidos entram no ditado.
Se a pressão termina num toque simples (ou num atalho como Ctrl+Win+D),
o microfone fecha em seguida, e em no máximo 2,5 s se nada acontecer.
Esse áudio fica só na memória. O indicador de microfone do Windows pode
piscar nesses casos; é o preço de não cortar o começo da fala. O
`AudioContext` e o worklet de captura passam a durar a sessão inteira,
suspensos entre ditados.

## 2026-12-22: Arquivo de dados ilegível nunca é sobrescrito

Uma trava momentânea de antivírus na abertura fazia o aplicativo começar
com as configurações padrão e gravá-las por cima das do usuário; o mesmo
podia apagar o histórico. Agora toda gravação passa por um arquivo
temporário e uma troca atômica, com nova tentativa quando o Windows diz
que o arquivo está em uso. O que não puder ser lido fica como está, o que
estiver danificado vira uma cópia `.invalid-*`, e o painel avisa.

## 2026-12-22: Modelos com revisão, tamanho e hash fixos

Retomar um download só é seguro quando o resultado pode ser conferido.
Os modelos Whisper passam a apontar para uma revisão do repositório, como
o Parakeet já fazia. O `.part` fica no disco quando a conexão cai (por até
7 dias) e sai quando o usuário cancela, o disco enche ou o arquivo final
não confere.

## 2026-12-22: Contagem de uso separada do histórico

O histórico guarda os últimos 200 ditados e pode ser limpo, então somá-lo
dava números errados. O uso por dia fica em `usage-stats.json`, só com
quantidade de ditados, palavras e segundos. Limpar o histórico não zera a
contagem, porque ali não há texto.

## 2026-12-22: Tela bloqueada conclui o ditado sem colar

Bloquear a tela ou suspender o computador depois de falar descartava a
fala inteira. Se a gravação já terminou, o ditado agora vai até o fim e
fica no histórico e na área de transferência, sem ser colado. Durante a
gravação continua valendo o descarte: ninguém está mais na frente do
microfone.

## 2026-12-22: Só cola o que foi relido na área de transferência

Outro programa pode segurar a área de transferência, e então o Ctrl+V
colava o conteúdo antigo. O texto é relido antes da colagem; se não estiver
lá, o painel e a cápsula dizem que não foi copiado. O auxiliar do Windows
que para de responder é trocado na hora, sem exigir reiniciar o aplicativo.

## 2026-12-22: O vocabulário corrige a grafia em qualquer motor

O vocabulário era enviado só ao Whisper, como dica, e não fazia nada com o
Parakeet, que é o modelo do dia a dia. Agora ele também corrige a grafia
no texto final, depois das regras do usuário e antes da revisão. Na dúvida
não mexe: termo igual ou parecido com palavra comum do português é
ignorado, e aproximação só vale para termos de 8 letras ou mais com um
único erro.

## 2026-12-22: Reunião longa resumida em partes

A partir de uns 90 minutos a transcrição passava do contexto do modelo e o
resumo cobria só metade da conversa. Textos longos são resumidos em partes
de 24 mil caracteres, depois unidas, com contexto fixo de 12288. Quando a
transcrição está pronta e só o resumo falhou, a nova tentativa refaz
apenas o resumo. Uma transcrição refeita só substitui a anterior se não
tiver mais trechos perdidos que ela.

## 2026-12-22: Painel desenhado em células

O painel segue uma regra: o que é sinal ao vivo é feito de células (fundo,
logo, relógio, onda da voz, etapas do ditado, semana) e o que se lê ou se
clica continua liso. O visual fica perto da logo sem atrapalhar a leitura.
As linhas claras do fundo só existem no Início e param antes do texto, da
barra lateral e dos cartões.

![Painel antes e depois](docs/images/panel-before-after.webp)

As cores são as da logo, azul e roxo. O verde fica reservado para o que está
funcionando ou deu certo: atalho ativo, processamento local, configuração
salva, modelo em uso, texto entregue ou copiado. Enquanto o aplicativo não
sabe, o sinal fica cinza. Seleção e gráficos não usam verde.

O fundo é canvas 2D, sem WebGL, porque o Parakeet usa a mesma GPU. São no
máximo 24 quadros por segundo e nenhum com a janela escondida ou com os
efeitos de animação do Windows desligados. A gravação exige que a janela
nunca seja freada em segundo plano, e por isso ela não percebe sozinha que
foi escondida: quem avisa é o processo principal, por `window:state`.

A cápsula não mudou: os arquivos dela ficaram fora deste trabalho.

## 2026-12-22: Transcrição que falhou pode ser repetida

A fala de uma transcrição que falhou fica só na memória, até o próximo
ditado ou até fechar o aplicativo. **Tentar de novo** usa as opções do
momento, porque o que falhou pode ter sido o modelo escolhido. O texto vai
para a área de transferência, sem colagem: o campo que esperava por ele
pode não ser mais o mesmo.

## 2026-12-23: Parakeet Ultra no lugar do Parakeet v3

O Parakeet v3 às vezes passava para o inglês no meio de um ditado em
português. O aplicativo percebia e refazia tudo com o Whisper, o que levou
em média 46 segundos nos ditados de 2 minutos e meio do teste. O Parakeet
Ultra parte do v3, usa o mesmo motor, tem a mesma velocidade e não passou
para o inglês nenhuma vez. Os números estão em
[docs/asr-model-comparison-2026-12.md](docs/asr-model-comparison-2026-12.md).

O aplicativo continua com um Parakeet só. Quem tem o v3 segue usando ele
até baixar o Ultra em **Modelos**, e o arquivo antigo é apagado na abertura
seguinte. A troca não é automática porque são 681 MB de download.

O detector de inglês continua ligado. Ele só refaz a transcrição quando há
um modelo Whisper instalado; sem nenhum, vale o texto do Parakeet.

## 2026-12-23: Quem instala agora começa com o Parakeet Ultra

O Parakeet Ultra passou a ser o padrão do ditado e das reuniões, e a página
**Modelos** o mostra primeiro, como recomendado. Vale para instalações novas:
quem já usa o aplicativo continua com o modelo que escolheu.

O motor dele exige mais do computador que o do Whisper. O aplicativo trata os
três casos em que ele não rodaria:

- **Sem placa de vídeo utilizável:** o servidor sobe no processador. Um
  ditado de 10 segundos leva 1,0 s na máquina de desenvolvimento. Antes eram
  1,7 s, porque o modelo era carregado de novo a cada ditado.
- **Sem driver de vídeo:** falta `vulkan-1.dll` no Windows e o motor nem abre.
  O Electron traz uma cópia, que entra no fim do `PATH` do motor.
- **Processador sem AVX2:** o motor fecha ao abrir. O aplicativo descobre isso
  pelo nome da biblioteca que o whisper.cpp escolhe, avisa antes do download e
  recomenda o Small.

Os três foram testados por simulação, não em computadores assim.

## 2026-12-23: A cápsula virou cinco barrinhas, embaixo na tela

A névoa colorida com a logo deu lugar a uma pílula pequena com cinco barras
brancas, escolhida entre oito opções mais simples. As barras sobem com a voz,
viram pontos que andam enquanto o texto é preparado e fecham num visto quando
ele é colado. Palavras só aparecem quando há algo a saber ou a fazer: a dica
do Esc, a contagem final, o microfone sem som, o Ctrl+V e o erro.

![Cápsula antes e depois](docs/images/capsule-before-after.webp)

No ditado ela fica embaixo, no centro. Na reunião continua no topo até a
transcrição acabar, porque o Meet e o Zoom têm os botões embaixo, no meio, e
ela ficaria sobre eles a reunião inteira.

A pílula é presa ao topo da janela dela, não ao meio. Num segundo monitor com
escala menor, o Windows faz a janela mais alta do que o pedido (71 px em vez
de 52), e a pílula sairia do lugar.

## 2026-12-24: Por que as reuniões saíam ruins, e o que mudou

Gravações reais de reuniões foram transcritas de novo e comparadas com um
segundo motor (Cohere Nano) como opinião independente. É diferença entre dois
motores, não erro medido contra um texto certo:

| Reunião de 10 minutos | Palavras | Diferença |
|---|---:|---:|
| Microfone, Parakeet v3 | 338 | 44,9% |
| Microfone, Parakeet Ultra | 506 | 14,6% |
| Chamada, Parakeet v3 | | 7,7% |
| Chamada, Parakeet Ultra | | 8,0% |

O modelo antigo perdia um terço da fala do microfone, e o resumo saía do que
sobrava. Cortar o áudio em pedaços menores, ou no silêncio, quase não mudou o
resultado do Ultra (de 11,7% a 14,6% no microfone), e um dos cortes inventou uma
fala. **A janela de 2 minutos fica.**

- **Transcrever de novo** aparece também em reunião pronta, para refazer as
  antigas com o modelo atual. Uma tentativa com mais falhas que a anterior é
  descartada.
- As **substituições e o dicionário** do ditado valem para a reunião.
- **O Ollama abre sozinho** para o resumo e fecha um minuto depois. Antes, com
  ele fechado, a reunião ficava sem resumo. Um Ollama que já estava aberto não é
  tocado.
- **Modelo do resumo automático:** usa o melhor instalado entre Qwen3.5 9B,
  Qwen3.5 4B e Qwen2.5 3B. Na mesma reunião, o 3B inverteu uma decisão, o 4B
  acertou o assunto e o 9B acertou também quem ficou com cada tarefa. No
  processador levaram 68, 156 e 274 segundos. Se o melhor passar do tempo, o
  menor assume. Quem tinha o 3B, que era o padrão, passa para o automático.

## 2026-12-24: O app percebe a chamada e pergunta se grava

Uma chamada é um programa conhecido (Discord, Zoom, Teams e outros) com o
microfone aberto. No navegador, o que separa o Meet de qualquer outra página é o
título da janela. `call-monitor.ps1` olha as sessões de áudio do Windows a cada
2 segundos.

- **Pergunta e nunca grava sozinho.** Sem resposta em 1 minuto, o aviso some.
  "Agora não" vale até aquela chamada acabar.
- **No fim da chamada pergunta se para**, e nunca para sozinho. Uma gravação
  esquecida continua com o que tocar depois, e um vídeo já virou tarefa num
  resumo.
- **Lista fechada de programas.** Ditado, gravador e OBS também abrem o
  microfone, e perguntar neles seria ruído. Em WhatsApp, Telegram e Signal só
  conta com som do outro lado, senão mensagem de voz pareceria chamada.
- **Entra 3 segundos depois e sai 10 segundos depois**, para trocar de fone ou de
  aba não virar outra chamada.
- **Sessões de áudio, e não o registro do Windows.** O histórico de uso do
  microfone no registro seria mais simples, mas estava parado no computador em
  que foi testado.
- O aviso fica no topo, onde está o cursor, não tira o foco da chamada e só a
  pílula recebe clique. Os títulos das janelas não vão para o log.
- Desligado em **Configurações → Reuniões**, o monitor nem roda.

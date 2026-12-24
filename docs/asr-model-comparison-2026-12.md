# Comparação de modelos de voz: 23/12/2026

O Parakeet Ultra entrou no lugar do Parakeet v3. No teste ele errou menos, não
passou para o inglês e manteve a velocidade, o tamanho e o motor.

## Como foi feito

Uma pessoa leu 15 textos em português do Brasil no próprio microfone: 328
palavras, em gravações de 2 a 29 segundos. Todos os modelos ouviram as mesmas
gravações no mesmo computador (Ryzen AI 9 HX 370, com Radeon 890M). Conta como
erro a palavra trocada, a mais ou faltando. Pontuação, acentos e jeitos
diferentes de escrever o mesmo número não contam. As gravações e os textos não
são publicados, só os totais.

## Resultado

| Modelo | Erros | Espera por texto (mediana) | Arquivo | Motor |
|---|---:|---:|---:|---|
| [Cohere Transcribe 2.0 Nano](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf) | 6 | 0,16 s | 528 MB | transcribe.cpp |
| **[Parakeet Ultra](https://huggingface.co/meaningwork/parakeet-ultra-gguf)** | **8** | **0,20 s** | **714 MB** | **o do app** |
| [Parakeet v3 pt-BR](https://huggingface.co/luanweslley77/parakeet-tdt-v3-ptbr-30s-gguf) | 8 | 0,15 s | 740 MB | transcribe.cpp |
| [Cohere Transcribe 2.0](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf) | 8 | 0,41 s | 1,4 GB | transcribe.cpp |
| [Fluid Speech Pro](https://huggingface.co/Straylight-dev/fluid-speech-pro-gguf) | 9 | 0,15 s | 740 MB | transcribe.cpp |
| Whisper Large V3 Turbo | 9 | 8,4 s | 574 MB | o do app, na CPU |
| Whisper Medium | 12 | 6,6 s | 539 MB | o do app, na CPU |
| Whisper Small | 16 | 2,4 s | 190 MB | o do app, na CPU |
| Parakeet v3 | 18 | 0,19 s | 714 MB | o do app |

De 6 a 9 erros em 328 palavras, a diferença pode ser acaso. O que separa os
modelos aparece quando o som muda ou o ditado é longo:

| | Parakeet v3 | Parakeet Ultra | Cohere Nano |
|---|---:|---:|---:|
| Erros a cada 100 palavras, em seis variações do som | 8,7 | 2,3 | 1,8 |
| Pior das seis variações | 16,7 | 3,1 | 2,1 |
| Ditados de 10 s a 2 min 30 com trechos em inglês | 6 de 15 | 0 de 15 | 0 de 15 |

As seis variações são a gravação original, mais baixa, com uma folga nas pontas,
com chiado, 5% mais rápida e 5% mais lenta. Os ditados longos juntam as mesmas
gravações.

Quando o v3 passa para o inglês, o aplicativo refaz a transcrição com o Whisper.
Nos ditados de 2 min 30, isso dava 5,7 erros a cada 100 palavras e 46 segundos de
espera. Com o Ultra foram 2,0 erros e 3,8 segundos.

## Por que o Ultra

- Roda no motor que o aplicativo já leva. É só trocar o arquivo.
- O Cohere Nano exigiria um segundo motor por uma diferença que pode ser acaso.
- Os números publicados vão na mesma direção: no FLEURS em português, 3,96% de
  erro contra 4,65% do v3
  ([card da Moondream](https://huggingface.co/moondream/parakeet-ultra)).

Nas dez amostras antigas do projeto os dois quase empatam: 18,1% de WER bruto
contra 19,6%, com a mesma velocidade na CPU
([parakeet-ultra.q8_0-report.json](historico/outputs/parakeet-ultra.q8_0-report.json),
feito com `node scripts/benchmark-parakeet.mjs`).

## Limites

É uma voz só, num computador só. Serve para escolher o modelo deste aplicativo,
não para dizer qual é o melhor em geral. Nenhum dos nove acerta nomes como
Vercel, Supabase e Claude Code. Quando o erro sai sempre igual, uma regra em
**Configurações → Substituições** resolve.

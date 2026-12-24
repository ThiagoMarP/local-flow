# NeMo-Speech.cpp para o Local Flow

Este diretório contém a release oficial **v0.1.0** do runtime de inferência da
NVIDIA para Windows x86_64 com backend **Vulkan** (GPU), que também roda na CPU.
Precisa de um processador com AVX2 e de `vulkan-1.dll`, que o Windows só tem
quando o driver de vídeo traz; sem ela o app usa a cópia que vem no Electron
(`src/main/services/parakeet-engine.cjs`).

- Arquivo de origem:
  <https://github.com/NVIDIA/NeMo-Speech.cpp/releases/download/v0.1.0/nemo-speech-0.1.0-windows-x86_64-vulkan.zip>
- SHA-256 do ZIP publicado pela NVIDIA:
  `b5e7b04a637da4eb25a60253e2db65774998e8dfb48c08b4db763009b82ac7ac`
- Executável: `bin/nemo-speech.exe` (as DLLs necessárias ficam em `bin/`,
  incluindo `ggml-vulkan.dll`).

Como o app usa:

- O servidor aquecido roda com `--device auto`, que neste motor quer dizer GPU:
  sem uma placa utilizável ele sai na hora, e o app o sobe com `--device cpu`.
- `GGML_VK_DISABLE_BFLOAT16=1`: drivers AMD antigos não têm a extensão de
  bfloat16 do Vulkan e, sem essa variável, o dispositivo nem sobe.
- O CLI é o plano B quando o servidor falha e roda sempre com `--device cpu`.
- Medido na Radeon 890M (driver de jan/2025): 5,2x mais rápido em ditados
  curtos e 6,1x em janelas de 2 min de reunião, com texto idêntico ao da CPU.
  Na CPU, este build tem o mesmo desempenho do build `cpu` anterior.
- Licença do runtime e avisos de terceiros: `share/licenses/nemo-speech/`.

O modelo é baixado separadamente pelo aplicativo:
`meaningwork/parakeet-ultra-gguf`, arquivo
`parakeet-ultra.q8_0.gguf`, revisão
`bb2ab0a6c9ba509e28abb1d258bb74e65ec93512`, 714.456.704 bytes,
SHA-256 `e59fc6d24bfc07c904311c53f46accd51dbbbab25ec9f1faebbf89e9e3825322`.
É a conversão para GGUF do
[Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra), que a
Moondream treinou a partir do `nvidia/parakeet-tdt-0.6b-v3`. Os dois usam a
licença [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). As medidas
acima foram feitas com o v3; o Ultra tem a mesma velocidade.

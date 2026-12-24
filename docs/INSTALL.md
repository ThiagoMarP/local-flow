# Instalação e desinstalação do Local Flow

## 1. Instalar

1. Baixe o arquivo `Local.Flow.Setup.x.y.z.exe`.
2. Execute o instalador. Ele é **por usuário** e não exige privilégios de
   administrador.
3. Escolha a pasta de instalação (opcional) e conclua. Serão criados atalhos no
   menu Iniciar e na área de trabalho.

> O instalador não é assinado digitalmente. Na primeira execução o Windows
> SmartScreen pode pedir confirmação: escolha **Mais informações → Executar
> assim mesmo**.

## 2. Baixar os modelos (primeiro uso)

O instalador inclui os mecanismos de transcrição, mas **não** os modelos de voz.
No primeiro uso:

1. Abra o Local Flow.
2. Na página **Modelos**, clique em **Baixar** no **Parakeet Ultra**, marcado como
   **Recomendado** (~681 MB). Dos quatro, é o mais rápido e o que menos errou no
   nosso [teste em português](asr-model-comparison-2026-12.md).
3. Aguarde a barra de progresso concluir. O primeiro modelo baixado já entra em
   uso, no ditado e nas reuniões.

![Página Modelos na primeira abertura, com o Parakeet Ultra recomendado](images/models-first-run.webp)

Os outros modelos também funcionam em português:

- **Small · rápido** (~190 MB): o menor download.
- **Medium · equilibrado** (~514 MB): entre o Small e o Large.
- **Large V3 Turbo · precisão** (~547 MB): o mais preciso dos três e o mais lento.

Para trocar o do ditado, clique em **Usar este** na mesma página.

> O Parakeet Ultra precisa de um processador com AVX2: Intel Core desde 2013 e
> AMD desde 2015 têm, mas alguns Celeron e Pentium mais novos não. Se o seu não
> tiver, o Local Flow avisa antes do download e recomenda o Small.

Nas reuniões o app pede ao Parakeet o horário de cada palavra, que é o que
permite intercalar as falas do seu microfone com as do áudio do sistema. Para
usar outro modelo só nas reuniões, escolha em **Configurações → Reuniões →
Modelo de voz**.

Os modelos são baixados de `huggingface.co` e salvos em
`%APPDATA%\local-flow\models`. Você pode baixar mais de um modelo e alternar
entre eles a qualquer momento.

### Revisão opcional com Ollama

Para os modos **limpo** e **inteligente**, instale o
[Ollama](https://ollama.com) e baixe o modelo padrão:

```powershell
ollama pull qwen2.5:3b
```

Para resumos de reunião mais fiéis, baixe também um modelo maior. O aplicativo usa
o melhor que encontrar:

```powershell
ollama pull qwen3.5:9b   # o melhor; precisa de uns 8 GB de memória livre
ollama pull qwen3.5:4b   # intermediário
```

O status do Ollama aparece em **Configurações → Revisão**. Sem o Ollama, o modo
**literal** continua funcionando normalmente.

## 3. Atualizar

Execute o instalador de uma versão mais nova. As configurações e os modelos já
baixados são preservados (ficam na pasta de dados do usuário, fora da pasta de
instalação).

Quem já usava o Parakeet v3 continua com ele e pode trocar pelo Parakeet Ultra:
na página **Modelos**, clique em **Atualizar**. Enquanto o novo baixa, o antigo
continua funcionando. O arquivo antigo é apagado na próxima vez que o Local Flow
abrir.

## 4. Desinstalar

1. Abra **Configurações do Windows → Aplicativos → Aplicativos instalados**.
2. Localize **Local Flow** e escolha **Desinstalar**. Também é possível usar o
   atalho *Desinstalar Local Flow* no menu Iniciar.

A desinstalação remove o programa, mas **mantém** seus dados em
`%APPDATA%\local-flow` (configurações, histórico, reuniões e modelos), para o
caso de uma reinstalação. Para remover tudo, apague essa pasta manualmente:

```powershell
Remove-Item "$env:APPDATA\local-flow" -Recurse -Force
```

## Solução de problemas

- **"whisper-cli.exe não foi encontrado"**: a instalação está incompleta.
  Reinstale o aplicativo.
- **O download do modelo falha**: verifique a conexão e o espaço em disco e
  clique em **Baixar** novamente. Se a conexão caiu no meio, o download continua
  de onde parou (o arquivo `.part` fica guardado por até 7 dias). Cancelar apaga
  o que já foi baixado.
- **O atalho global não funciona**: outro aplicativo pode estar usando a mesma
  combinação. Ajuste em **Configurações → Atalhos**.
- **A inserção automática não cola**: confirme que **Colar automaticamente**,
  em **Configurações → Sistema**, está ativo e que o campo de destino aceita
  `Ctrl+V`.

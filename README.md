# Reconstrução do Winigolf

Estudo incremental de um minigolfe freeware antigo para Windows 32 bits e protótipo moderno em C#/.NET 10.

## Conteúdo

- [`simulator/`](simulator/README.md): núcleo físico, simulador de linha de comando, laboratório Windows Forms, cliente raylib e ferramenta de auditoria da mira.
- [`web/`](web/): página do jogo para navegador, atendida por `simulator/src/Winigolf.Server`. [Como funciona e como executar](docs/30-versao-web-com-servidor.md).
- [`docs/`](docs/README.md): notas da engenharia reversa, especificação física, evidências estáticas e dados dos 36 campos.
- [`artifacts/`](artifacts/): relatórios e capturas de versões específicas dos testes citados pela documentação. São evidências de execução, não saídas necessárias para compilar.

## Executar no Windows

Instale o SDK .NET 10. Na raiz deste repositório:

```powershell
dotnet build Winigolf.sln
dotnet run --project simulator/src/Winigolf.Simulator -- verify
dotnet run --project simulator/src/Winigolf.Game
```

`Winigolf.sln` reúne o núcleo físico, o console, o laboratório visual, o cliente raylib, o servidor web e a ferramenta `AimAudit`; também pode ser aberto no Visual Studio.

O cliente centraliza a câmera na bola antes de cada tacada. Os padrões de câmera (incluindo permissões de vista de cima e giro manual) ficam em [`CameraOptions.cs`](simulator/src/Winigolf.Game/CameraOptions.cs). Veja [comportamento e configuração](docs/24-opcoes-de-camera-e-foco-na-bola.md).

Ao abrir, cadastre de 1 a 6 jogadores para uma partida local com cores, bolas transparentes e placar individual. [Controles e regras da partida](docs/27-partida-local-com-varios-jogadores.md).

A cena ocupa toda a janela, com o placar sobreposto. A [animação de captura](docs/28-cena-na-janela-inteira-e-captura-com-velocidade.md) aproveita a direção e a velocidade da bola sem alterar o resultado físico da tacada.

No Visual Studio, use Winigolf.Game como projeto de inicialização. Para o laboratório, use Winigolf.Viewer. O restore baixa `Raylib-cs` e `Iced` do NuGet.org nas versões fixadas pelos projetos, portanto o primeiro build desses projetos precisa de rede. Os textos das licenças estão em `simulator/licenses/`.

As capturas e relatórios em `artifacts/` documentam resultados históricos. Para gerar novos resultados, passe um caminho de saída sob `artifacts/`; os diretórios `bin/`, `obj/` e `.cache/` são locais e ignorados pelo Git.

## Jogar no navegador

Com o SDK .NET 10 e o Node 22:

```bash
cd web && npm install && npm run build && cd ..
dotnet run --project simulator/src/Winigolf.Server
```

Abra `http://localhost:8080`, escolha nome e cor e crie uma partida. Outras pessoas entram pela lista, pelo código ou pelo link de convite.

### Com Docker

Não precisa instalar o SDK nem o Node. O `Dockerfile` compila a página e o servidor:

```bash
docker build -t winigolf .
docker run --rm -p 8080:8080 winigolf
```

Para deixar sempre ligado, inclusive depois de reiniciar a máquina:

```bash
docker run -d --name winigolf --restart unless-stopped -p 8080:8080 winigolf
```

- **Outra porta:** mude só o primeiro número, por exemplo `-p 80:8080`.
- **Outras opções:** as da seção `Server` de [`appsettings.json`](simulator/src/Winigolf.Server/appsettings.json) entram com `-e`, por exemplo `-e WINIGOLF_Server__TurnSeconds=90`.
- **Verificar a imagem:** `docker run --rm winigolf --self-test`.
- **Atualizar:** o contêiner não guarda dados, e recriá-lo encerra as partidas em andamento.

  ```bash
  git pull
  docker build -t winigolf .
  docker rm -f winigolf
  docker run -d --name winigolf --restart unless-stopped -p 8080:8080 winigolf
  ```

## Limites e origem dos dados

O executável original, o arquivo de ajuda, a música MIDI, o projeto/banco do Ghidra e os caches da análise permanecem fora deste repositório. Os dados JSON dos campos e as conclusões documentadas foram extraídos/analisados a partir do executável; veja as notas de método e confiança em `docs/`.

Os seis WAVs em `simulator/assets/audio/` foram extraídos sem conversão dos recursos do jogo. Não foi identificada uma licença de redistribuição para esses sons. Este repositório está privado por enquanto; reavalie ou remova esses recursos antes de torná-lo público.

O código deste protótipo ainda não tem uma licença de distribuição declarada. A presença de um jogo freeware como objeto de estudo não implica uma licença para o executável ou seus recursos originais.

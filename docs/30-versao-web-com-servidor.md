# Versão web com servidor de partidas

2026-12-23. Página web em que cada pessoa escolhe nome e cor da bolinha, vê as partidas abertas, cria ou entra em uma e joga pelo próprio navegador, no computador ou no celular. O servidor é C# e usa o mesmo motor do jogo de desktop.

## Divisão de responsabilidades

```mermaid
flowchart LR
    A[Navegador A] <-->|WebSocket| S[Winigolf.Server<br/>salas, turnos, relógio]
    B[Navegador B] <-->|WebSocket| S
    S --> P[Winigolf.Physics<br/>+ GameSession.cs]
```

- `simulator/src/Winigolf.Server`: ASP.NET Core. Entrega a página, os campos (`/courses.json`) e o WebSocket (`/ws`). Decide de quem é a vez, simula a tacada, conta o placar e controla o tempo.
- `web/`: página em TypeScript com Three.js. **Não tem física**: recebe a trajetória pronta e a desenha.
- `GameSession.cs` é compilado nos dois programas. Recebeu `ForfeitStroke`, usado só online quando o tempo acaba.

O modo TV com celulares de `Winigolf.Game` (documento 29) continua existindo e não usa este servidor.

## Uma tacada

1. O navegador envia a puxada em eixos do campo e o número do turno. Enquanto a pessoa mira, os demais recebem prévias.
2. O servidor confere a vez e o turno, limita a força e calcula com `Aim.FromDrag` e `Simulator.Run` (`surface-traversal-2`).
3. Todos recebem a trajetória inteira: posição a cada 20 ms, rebotes e resultado. Nas 864 tacadas de referência isso dá cerca de 4 KB, 9 KB na maior.
4. O placar só muda no servidor quando a bola termina de rolar. Depois da pausa de `LocalMatch` passa a vez.

A força é proporcional ao tamanho do arraste na tela, com 100% = 250 unidades de puxada, e a direção é a vista no chão. Diferente do desktop, a força **não depende da inclinação da câmera nem do zoom**, para que a mesma puxada valha igual para todos. Só existe o modo do botão esquerdo.

A câmera gira a cada turno, como no original. Em tela em pé, a página mantém o caminho até o buraco próximo da vertical, para a pista caber maior.

Os sons são os seis efeitos originais, nas mesmas situações e volumes de `GameAudio.cs`. A única adição é um toque curto que avisa que chegou a sua vez.

## Regras acrescentadas para jogar pela internet

| Situação | O que acontece |
|---|---|
| 60 s sem bater, com mais de um jogador | Conta uma tacada, a bola fica onde está e a vez passa |
| Conexão caiu | O lugar fica guardado por 90 s; a página reconecta sozinha |
| Não voltou, ou saiu | Sai da partida, que continua sem ele; o papel de anfitrião passa adiante |
| Recarregar a página | Continua no mesmo lugar |
| Outra aba do mesmo navegador | É outro jogador, enquanto a primeira estiver aberta |
| Cor já usada na sala | Recebe a próxima livre; pode trocar antes de começar |
| Tacada que o motor não resolve | Conta a tacada e a bola não sai do lugar |

Só o anfitrião escolhe quantidade e ordem das pistas, se a partida aparece na lista, e começa o jogo. Não se entra em partida já começada.

## Executar

Requer SDK .NET 10 e Node 22.

```bash
cd web && npm install && npm run build && cd ..
dotnet run --project simulator/src/Winigolf.Server        # http://localhost:8080
dotnet run --project simulator/src/Winigolf.Server -- --self-test
```

Para mexer na página com recarga automática, deixe o servidor rodando e use `npm run dev` em `web/`.

Para publicar, compile a página **antes**: `dotnet publish simulator/src/Winigolf.Server -c Release -o <pasta>`. A pasta contém tudo; a máquina precisa do runtime ASP.NET Core 10. Porta, tempos e limite de salas ficam na seção `Server` de `appsettings.json` ou em variáveis como `WINIGOLF_Server__Port`. Na internet, coloque um proxy com HTTPS à frente, com suporte a WebSocket.

### Docker

O `Dockerfile` da raiz compila a página e o servidor. Para deixar rodando e voltar junto com o Docker depois de reiniciar a máquina:

```bash
docker build -t winigolf .
docker run -d --name winigolf --restart unless-stopped -p 8080:8080 winigolf
docker run --rm winigolf --self-test   # verificações dentro da imagem
```

Para usar outra porta na máquina, mude só o primeiro número (`-p 80:8080`). As demais opções entram como `-e WINIGOLF_Server__TurnSeconds=90`. Depois de um `git pull`, repita o `build`, rode `docker rm -f winigolf` e o `run` de novo. O contêiner não guarda dados, e recriá-lo encerra as partidas em andamento.

As mensagens estão em `Protocol.cs`, espelhadas em `web/src/protocol.ts`; altere as duas juntas.

## Limites atuais

- As partidas vivem na memória de um único processo: reiniciar o servidor encerra todas, e não dá para dividir salas entre vários servidores.
- Não há contas, histórico, recordes nem moderação de nomes.
- A página inclui os seis WAVs originais, a pedido do usuário, para uso próprio. Eles não têm licença de redistribuição identificada, e os dados dos campos também vêm do jogo original: reavalie os dois antes de hospedar a página para outras pessoas.
- Verificado em Chromium, com toque e telas de celular emulados. Falta testar em aparelhos reais, Safari e Firefox, e medir com muitas partidas simultâneas.

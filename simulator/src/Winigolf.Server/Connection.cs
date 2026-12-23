using System.Diagnostics;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;

namespace Winigolf.Server;

/// <summary>One WebSocket. Reads and writes here; decisions belong to the Lobby loop.</summary>
internal sealed class Connection(WebSocket socket, Lobby lobby)
{
    private const int MaxMessageBytes = 4096;
    private const int MaxMessagesPerSecond = 80;
    // A page that cannot keep up is dropped instead of piling messages up in memory; it reconnects by itself.
    private readonly Channel<byte[]> outgoing = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(256) { SingleReader = true });
    private (int Code, string Reason) closing = ((int)WebSocketCloseStatus.NormalClosure, "");
    private Player? player;

    public void Send(byte[] message)
    {
        if (!outgoing.Writer.TryWrite(message) && outgoing.Writer.TryComplete()) socket.Abort();
    }

    /// <summary>Closes after what is already queued has been sent.</summary>
    public void Close(int code, string reason)
    {
        closing = (code, reason);
        outgoing.Writer.TryComplete();
    }

    public async Task RunAsync(CancellationToken cancellation)
    {
        var sending = SendLoopAsync(cancellation);
        try { await ReceiveLoopAsync(cancellation); }
        catch (Exception ex) when (ex is OperationCanceledException or WebSocketException) { }
        lobby.Post(() => { if (player is not null) lobby.Disconnect(player, this); });
        outgoing.Writer.TryComplete();
        await sending;
    }

    private async Task SendLoopAsync(CancellationToken cancellation)
    {
        try
        {
            await foreach (var message in outgoing.Reader.ReadAllAsync(cancellation))
                await socket.SendAsync(message, WebSocketMessageType.Text, true, cancellation);
            using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                await socket.CloseOutputAsync((WebSocketCloseStatus)closing.Code, closing.Reason, limit.Token);
        }
        catch (Exception ex) when (ex is OperationCanceledException or WebSocketException or ObjectDisposedException) { }
    }

    private async Task ReceiveLoopAsync(CancellationToken cancellation)
    {
        var buffer = new byte[MaxMessageBytes];
        var windowStart = Stopwatch.GetTimestamp(); var received = 0; var greeted = false;
        while (true)
        {
            var length = 0;
            ValueWebSocketReceiveResult part;
            do
            {
                if (length == buffer.Length) { Close((int)WebSocketCloseStatus.MessageTooBig, "message too big"); return; }
                part = await socket.ReceiveAsync(buffer.AsMemory(length), cancellation);
                if (part.MessageType == WebSocketMessageType.Close) return;
                length += part.Count;
            } while (!part.EndOfMessage);

            if (Stopwatch.GetElapsedTime(windowStart).TotalSeconds > 1) { windowStart = Stopwatch.GetTimestamp(); received = 0; }
            if (++received > MaxMessagesPerSecond) { Close((int)WebSocketCloseStatus.PolicyViolation, "too many messages"); return; }

            JsonElement message;
            try { message = JsonSerializer.Deserialize<JsonElement>(buffer.AsSpan(0, length)); }
            catch (JsonException) { continue; }
            if (message.ValueKind != JsonValueKind.Object) continue;

            if (greeted) { lobby.Post(() => lobby.Handle(player!, this, message)); continue; }
            if (!message.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String || !type.ValueEquals("hello")) continue;
            if (!message.TryGetProperty("protocol", out var version) || version.ValueKind != JsonValueKind.Number ||
                !version.TryGetInt32(out var number) || number != Protocol.Version)
            { Close(Protocol.CloseOutdated, "outdated"); return; }
            greeted = true;
            lobby.Post(() => player = lobby.Enter(this, message));
        }
    }
}

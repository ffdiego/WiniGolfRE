using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Winigolf.Physics;

namespace Winigolf.Server;

internal sealed class Player
{
    public string Id { get; } = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
    public string Token { get; } = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
    public string Name { get; private set; } = "Jogador";
    public string Color { get; private set; } = Protocol.Colors[0];
    public Room? Room { get; set; }
    /// <summary>Null while disconnected.</summary>
    public Connection? Connection { get; set; }
    public long LastAimAt { get; set; }
    public Lobby.Delay? Grace { get; set; }
    public void Send(object message) => Connection?.Send(Protocol.Encode(message));

    public void SetProfile(string? name, string? color)
    {
        if (name is not null)
        {
            // Control and invisible formatting characters could disguise or break a name.
            var visible = string.Concat(name.EnumerateRunes().Select(r => Rune.GetUnicodeCategory(r) switch
            {
                UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.Surrogate or UnicodeCategory.PrivateUse
                    or UnicodeCategory.OtherNotAssigned or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator => " ",
                _ => r.ToString()
            }));
            var clean = string.Join(' ', visible.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
            var end = 0;
            foreach (var rune in clean.EnumerateRunes())
            {
                if (end + rune.Utf16SequenceLength > Protocol.MaxName) break;
                end += rune.Utf16SequenceLength;
            }
            clean = clean[..end].Trim();
            if (clean.Length > 0) Name = clean;
        }
        if (color is not null && Protocol.Colors.Contains(color)) Color = color;
    }
}

/// <summary>
/// Players, rooms and clocks. Everything here runs in a single loop fed by Post, one action at
/// a time, so there are no locks: sockets and timers only queue work.
/// </summary>
internal sealed class Lobby(Course[] courses, ServerOptions options, ILogger logger) : IDisposable
{
    private readonly Channel<Action> work = Channel.CreateUnbounded<Action>(new() { SingleReader = true });
    private readonly Dictionary<string, Room> rooms = [];
    private readonly Dictionary<string, Player> players = []; // by token
    private bool listPending;
    public Course[] Courses { get; } = courses;
    public ServerOptions Options { get; } = options;

    public void Post(Action action) => work.Writer.TryWrite(action);

    public async Task RunAsync()
    {
        await foreach (var action in work.Reader.ReadAllAsync())
        {
            try { action(); }
            catch (Exception ex) { logger.LogError(ex, "Falha ao processar uma ação da sala"); }
        }
    }

    public void Dispose() => work.Writer.TryComplete();

    /// <summary>A cancelled delay never runs, even if its timer already fired and is waiting in the queue.</summary>
    internal sealed class Delay
    {
        private readonly Timer timer;
        private bool cancelled;
        public Delay(Lobby lobby, double milliseconds, Action action) =>
            timer = new Timer(_ => lobby.Post(() => { if (cancelled) return; Cancel(); action(); }), null,
                TimeSpan.FromMilliseconds(Math.Max(0, milliseconds)), Timeout.InfiniteTimeSpan);
        public void Cancel() { cancelled = true; timer.Dispose(); }
    }

    /// <summary>
    /// Finds the player of a saved token or makes a new one. Without takeover (a new tab of the
    /// same browser) a player who is still connected elsewhere is left alone.
    /// </summary>
    public Player Enter(Connection connection, JsonElement hello)
    {
        var takeover = hello.TryGetProperty("takeover", out var value) && value.ValueKind == JsonValueKind.True;
        Player? player = null;
        if (Text(hello, "token") is { } token && players.TryGetValue(token, out var known) &&
            (takeover || known.Connection is null)) player = known;
        if (player is null) { player = new Player(); players.Add(player.Token, player); }

        player.Grace?.Cancel(); player.Grace = null;
        var previous = player.Connection;
        player.Connection = connection;
        previous?.Close(Protocol.CloseReplaced, "replaced");
        // During a match this only takes effect in the next one.
        player.SetProfile(Text(hello, "name"), Text(hello, "color"));
        player.Send(new WelcomeMessage(player.Id, player.Token));
        if (player.Room is { } room) room.Resume(player); else SendRooms(player);
        return player;
    }

    public void Disconnect(Player player, Connection connection)
    {
        if (player.Connection != connection) return; // already replaced
        player.Connection = null;
        player.Room?.Publish();
        player.Grace = new Delay(this, Options.ReconnectSeconds * 1000, () =>
        {
            player.Room?.Remove(player);
            players.Remove(player.Token);
        });
    }

    public void Handle(Player player, Connection connection, JsonElement message)
    {
        // A replaced connection may still have messages on the way.
        if (player.Connection != connection) return;
        var room = player.Room;
        switch (Text(message, "type"))
        {
            case "profile":
                player.SetProfile(Text(message, "name"), Text(message, "color"));
                room?.RefreshProfile(player);
                break;
            case "create":
                if (room is not null) return;
                if (rooms.Count >= Options.MaxRooms) { Refuse(player, "O servidor está cheio. Tente de novo daqui a pouco."); return; }
                var created = new Room(this, NewCode(), player, Settings(message));
                rooms.Add(created.Code, created);
                break;
            case "join":
                var code = (Text(message, "code") ?? "").Trim().ToUpperInvariant();
                if (room is not null) { if (room.Code != code) Refuse(player, "Saia da partida atual antes de entrar em outra."); return; }
                if (!rooms.TryGetValue(code, out var target)) Refuse(player, $"Não encontramos a partida {code[..Math.Min(8, code.Length)]}.");
                else if (target.Status != RoomStatus.Waiting) Refuse(player, "Essa partida já começou.");
                else if (target.MemberCount >= Protocol.MaxPlayers) Refuse(player, "Essa partida está cheia.");
                else target.Add(player);
                break;
            case "leave":
                room?.Remove(player);
                player.Send(new LeftMessage());
                SendRooms(player);
                break;
            case "settings": if (room?.Host == player) room.Change(Settings(message)); break;
            case "start": if (room?.Host == player) room.Start(); break;
            case "again": if (room?.Host == player) room.Again(); break;
            case "aim": if (room is not null && Pull(message, out var aim)) room.Aim(player, aim); break;
            case "shot": if (room is not null && Pull(message, out var shot)) room.Shoot(player, shot); break;
        }
    }

    public void Forget(Room room) => rooms.Remove(room.Code);

    /// <summary>Tells everybody outside a room, at most every 300 ms.</summary>
    public void RoomsChanged()
    {
        if (listPending) return;
        listPending = true;
        _ = new Delay(this, 300, () =>
        {
            listPending = false;
            var message = Protocol.Encode(List());
            foreach (var player in players.Values) if (player.Room is null) player.Connection?.Send(message);
        });
    }

    private RoomsMessage List() => new(rooms.Values.Where(r => r.IsListed).OrderBy(r => r.Status).Take(50).Select(r => r.Summary()).ToArray());
    private void SendRooms(Player player) => player.Send(List());
    private static void Refuse(Player player, string message) => player.Send(new ErrorMessage(message));

    private string NewCode()
    {
        for (;;)
        {
            var code = RandomNumberGenerator.GetString("ABCDEFGHJKLMNPQRSTUVWXYZ", 5);
            if (!rooms.ContainsKey(code)) return code;
        }
    }

    private static string? Text(JsonElement json, string name)
    {
        if (!json.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String) return null;
        try { return value.GetString(); }
        catch (InvalidOperationException) { return null; } // escaped half of a surrogate pair
    }

    private static RoomSettings Settings(JsonElement message)
    {
        if (!message.TryGetProperty("settings", out var s) || s.ValueKind != JsonValueKind.Object) return new(true, 6, false);
        var count = s.TryGetProperty("courseCount", out var c) && c.ValueKind == JsonValueKind.Number && c.TryGetInt32(out var n) &&
            Protocol.CourseCounts.Contains(n) ? n : 6;
        return new(!s.TryGetProperty("isPublic", out var p) || p.ValueKind != JsonValueKind.False, count,
            s.TryGetProperty("shuffled", out var r) && r.ValueKind == JsonValueKind.True);
    }

    private static bool Pull(JsonElement message, out AimMessage pull)
    {
        pull = null!;
        if (!Number(message, "turn", out var turn) || !Number(message, "x", out var x) || !Number(message, "y", out var y) ||
            turn is < 0 or > int.MaxValue) return false;
        pull = new((int)turn, x, y);
        return true;
    }

    private static bool Number(JsonElement json, string name, out double number)
    {
        number = 0;
        return json.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out number) && double.IsFinite(number);
    }
}

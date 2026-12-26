using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Winigolf.Physics;

namespace Winigolf.Server;

/// <summary>Same style as the other projects: --self-test, no test framework, exit code 1 on failure.</summary>
internal static class ServerChecks
{
    private const double Weak = 20, HoleInOne = 100; // on course 1; the second gives speed 10

    public static async Task<int> RunAsync(Course[] courses)
    {
        var passed = 0; var failed = 0;
        void Check(bool success, string description)
        {
            if (success) passed++;
            else { failed++; Console.WriteLine($"FALHOU: {description}"); }
        }
        MatchChecks(courses, Check);
        (string, Func<Task>)[] network =
        [
            ("Partida completa", () => WholeMatch(courses, Check)), ("Fora da vez", () => OutOfTurn(courses, Check)),
            ("Reconexão", () => Reconnect(courses, Check)), ("Abandono", () => Abandon(courses, Check)),
            ("Relógio", () => Clock(courses, Check)), ("Salas privadas e lixo", () => PrivateAndGarbage(courses, Check)),
            ("Página", () => Page(courses, Check))
        ];
        await Task.WhenAll(network.Select(async item =>
        {
            try { await item.Item2(); }
            catch (Exception ex) { Check(false, $"{item.Item1}: {ex.Message}"); }
        }));
        Console.WriteLine($"{passed}/{passed + failed} checks passed.");
        return failed == 0 ? 0 : 1;
    }

    private static void MatchChecks(Course[] courses, Action<bool, string> check)
    {
        OnlineMatch Match(int count, params string[] players) => new(courses[..count], players);
        void Play(OnlineMatch match, double pull)
        {
            check(match.Shoot(match.Active.Id, match.Turn, -pull, 0), "Active player may shoot");
            match.SettleShot(); match.Advance();
        }

        var turns = Match(2, "a", "b", "c");
        check(!turns.Shoot("b", 1, -Weak, 0) && !turns.Shoot("a", 2, -Weak, 0) && !turns.Shoot("a", 1, 1, 1) &&
            !turns.Shoot("a", 1, double.NaN, 0), "Out of turn, stale, tiny and invalid shots are refused");
        check(turns.Shoot("a", 1, -Weak, 0) && !turns.Shoot("a", 1, -Weak, 0), "No second shot while the ball rolls");
        check(turns.Active.Session.Ball.Position == courses[0].Start && turns.DescribeShot(0)!.Path.Count == (turns.Active.Session.Shot!.Steps + 1) * 3,
            "The page gets the whole path while the scoreboard still waits");
        turns.SettleShot(); turns.Advance();
        var ball = turns.Seats[0].Session.Ball;
        Play(turns, Weak); Play(turns, Weak);
        check(turns.Active.Id == "a" && turns.Active.Session.Ball == ball && ball.Position.X > -250, "Turns go around and balls stay where they stopped");

        var aim = Match(1, "a");
        aim.Shoot("a", 1, 30, -40);
        var velocity = aim.Active.Session.Shot!.Frames[0].State.Velocity;
        var speed = 50 * Math.Sqrt(50) * .01;
        check(Math.Abs(velocity.X + .6 * speed) < 1e-9 && Math.Abs(velocity.Y - .8 * speed) < 1e-9,
            "The ball goes opposite to the pull, in course axes, with the L^1.5 curve");

        var finish = Match(2, "a", "b");
        finish.Shoot("a", 1, -HoleInOne, 0);
        check(!finish.Active.Captured, "Capture is not announced before the ball gets there");
        finish.SettleShot();
        check(finish.Active.Captured && finish.SettledSeconds == 3, "Hole in one with the longer pause under par");
        finish.Advance(); Play(finish, Weak);
        check(finish.Active.Id == "b" && finish.Hole == 0, "Who finished waits for the others");
        Play(finish, HoleInOne);
        check(finish.Hole == 1 && finish.Active.Id == "a" && finish.Seats.All(s => s.Session.Strokes == 0) &&
            finish.Seats[0].Session.Scores[1] == 1 && finish.Seats[1].Session.Scores[1] == 2, "Next course resets the balls and keeps the scores");

        var order = Match(3, "a", "b", "c");
        Play(order, Weak); Play(order, HoleInOne); Play(order, HoleInOne); Play(order, HoleInOne); // a: 2, b: 1, c: 1
        check(order.Hole == 1 && order.Active.Id == "b" && string.Concat(order.Seats.Select(s => s.Id)) == "bca",
            "Fewest strokes play first on the next course, and ties keep their order");
        order.Leave("b");
        while (order.Hole == 1) { order.TimeOut(); order.Advance(); }
        check(order.Active.Id == "c" && string.Concat(order.Seats.Select(s => s.Id)) == "cab", "Those who left go to the end of the order");
        order.Shoot("c", order.Turn, 0, 60);
        check(order.DescribeShot(0)!.Strength == 24, "The strength is shown to everybody");

        var limit = Match(1, "a");
        for (var i = 0; i < 7; i++) { check(!limit.Over, "Still playing before the seventh miss"); Play(limit, 6); }
        check(limit.Over && limit.Seats[0].Session.Scores[1] == 9, "Seventh miss scores 9 and ends the match");

        var clock = Match(1, "a", "b");
        clock.TimeOut();
        check(clock.Seats[0].Session.Strokes == 1 && clock.Seats[0].Session.Ball.Position == courses[0].Start && clock.DescribeShot(0) is null,
            "Timing out costs a stroke and leaves the ball");
        clock.Advance();
        check(clock.Active.Id == "b", "Timing out passes the turn");
        for (var i = 0; i < 20 && !clock.Over; i++) { clock.TimeOut(); clock.Advance(); }
        check(clock.Over && clock.Seats.All(s => s.Session.Scores[1] == 9), "An abandoned match always ends");

        var leave = Match(2, "a", "b", "c");
        leave.Shoot("a", 1, -Weak, 0); leave.Leave("a");
        check(leave.Active.Id == "b" && leave.Phase == Phase.Aim, "Leaving during the own shot passes the turn");
        leave.Leave("c"); Play(leave, HoleInOne);
        check(leave.Hole == 1 && leave.Active.Id == "b", "Those who left are not waited for");
        leave.Leave("b");
        check(leave.Over, "The match ends when everybody left");
    }

    private static async Task WholeMatch(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses);
        var ana = await server.ConnectAsync("Ana");
        var bia = await server.ConnectAsync("  Bia\u202e  Silva \n");
        ana.Send(new { type = "create", settings = Settings() });
        var list = await bia.NextAsync("rooms", m => m.GetProperty("rooms").GetArrayLength() == 1);
        bia.Send(new { type = "join", code = list.GetProperty("rooms")[0].GetProperty("code").GetString()!.ToLowerInvariant() });
        var players = (await bia.RoomAsync()).GetProperty("players");
        check(players[0].GetProperty("name").GetString() == "Ana" && players[1].GetProperty("name").GetString() == "Bia Silva", "Names arrive clean");
        check(players[0].GetProperty("color").GetString() != players[1].GetProperty("color").GetString(), "Colors never repeat in a room");

        bia.Send(new { type = "start" }); // ignored: only the host starts
        ana.Send(new { type = "start" });
        var room = await ana.RoomAsync(r => Status(r) == "playing");
        check(Active(room) == ana.Id, "The first to arrive starts");
        ana.Send(new { type = "aim", turn = Turn(room), x = -50, y = 0 });
        check((await bia.NextAsync("aim")).GetProperty("x").GetDouble() == -50, "The others see the aim live");

        for (var turns = 0; Status(room) == "playing"; turns++)
        {
            if (turns > 60) throw new InvalidOperationException("The match does not end");
            var (active, turn) = (Active(room), Turn(room));
            (active == ana.Id ? ana : bia).Send(new { type = "shot", turn, x = -100, y = 0 });
            var shot = await ana.NextAsync("shot");
            check(shot.GetProperty("playerId").GetString() == active && shot.GetProperty("path").GetArrayLength() > 3, "Everybody gets the trajectory");
            room = await ana.RoomAsync(r => Status(r) == "finished" || Turn(r) > turn);
        }
        check(room.GetProperty("players").EnumerateArray().All(p => p.GetProperty("scores").EnumerateArray().Count(s => s.GetInt32() is >= 1 and <= 9) == 3),
            "Every course has a score at the end");
        ana.Send(new { type = "again" });
        check((await bia.RoomAsync(r => Status(r) == "waiting")).GetProperty("players").GetArrayLength() == 2, "The same group can play again");
    }

    private static async Task OutOfTurn(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses);
        var (ana, bia) = await server.PairAsync();
        ana.Send(new { type = "start" });
        var room = await bia.RoomAsync(r => Status(r) == "playing");
        bia.Send(new { type = "shot", turn = Turn(room), x = -100, y = 0 });
        room = await bia.RoomAsync();
        check(room.GetProperty("match").GetProperty("phase").GetString() == "aim" && room.GetProperty("players")[1].GetProperty("strokes").GetInt32() == 0,
            "Shots out of turn are refused by the server");
    }

    private static async Task Reconnect(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses, new());
        var (ana, bia) = await server.PairAsync();
        ana.Send(new { type = "start" });
        var room = await ana.RoomAsync(r => Status(r) == "playing");
        ana.Send(new { type = "shot", turn = Turn(room), x = -100, y = 0 });
        await ana.NextAsync("shot");
        var tab = await server.ConnectAsync("Bia", bia.Token);
        check(tab.Id != bia.Id, "A new tab of the same browser is a new player");
        bia.Abort();
        await ana.RoomAsync(r => !r.GetProperty("players")[1].GetProperty("connected").GetBoolean());
        var back = await server.ConnectAsync("Bia", bia.Token);
        check(back.Id == bia.Id, "A dropped player gets the seat back");
        check((await back.NextAsync("shot")).GetProperty("elapsedMs").GetDouble() > 0, "Coming back during a shot shows the rolling ball");
        var reload = await server.ConnectAsync("Bia", bia.Token, takeover: true);
        check(reload.Id == bia.Id && await back.ClosedAsync() == Protocol.CloseReplaced, "A reload takes the old connection over");
    }

    private static async Task Abandon(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses, new() { ReconnectSeconds = .05 });
        var (ana, bia) = await server.PairAsync();
        ana.Send(new { type = "start" });
        await bia.RoomAsync(r => Status(r) == "playing");
        ana.Abort();
        var room = await bia.RoomAsync(r => r.GetProperty("players")[0].GetProperty("left").GetBoolean());
        check(room.GetProperty("hostId").GetString() == bia.Id && Active(room) == bia.Id, "Turn and host role pass on when somebody is gone");
        check(room.GetProperty("match").GetProperty("remainingMs").ValueKind == JsonValueKind.Null, "No clock when playing alone");
    }

    private static async Task Clock(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses, new() { TurnSeconds = .1, TimeScale = .01 });
        var (ana, bia) = await server.PairAsync();
        ana.Send(new { type = "start" });
        var room = await bia.RoomAsync(r => Status(r) == "playing" && Active(r) == bia.Id);
        check(room.GetProperty("players")[0].GetProperty("strokes").GetInt32() == 1, "The clock takes the turn away");
    }

    private static async Task PrivateAndGarbage(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses);
        var ana = await server.ConnectAsync("Ana");
        ana.Send(new { type = "create", settings = Settings(isPublic: false) });
        var code = (await ana.RoomAsync()).GetProperty("code").GetString();
        var bia = await server.ConnectAsync("Bia");
        check((await bia.NextAsync("rooms")).GetProperty("rooms").GetArrayLength() == 0, "Private rooms are not listed");
        foreach (var text in new[] { "{", "null", "[]", "1", "{}", "{\"type\":5}", "{\"type\":\"join\"}", "{\"type\":\"join\",\"code\":{}}",
            "{\"type\":\"settings\"}", "{\"type\":\"shot\",\"turn\":\"x\",\"x\":null}", "{\"type\":\"shot\",\"turn\":1e99,\"x\":1,\"y\":1}",
            "{\"type\":\"profile\",\"name\":5,\"color\":\"red\"}", "{\"type\":\"profile\",\"name\":\"\\ud800\"}", "{\"type\":\"create\",\"settings\":[]}",
            "{\"type\":\"leave\"}" }) bia.SendText(text);
        bia.Send(new { type = "join", code = "NADA" });
        await bia.NextAsync("error", m => m.GetProperty("message").GetString()!.Contains("NADA"));
        bia.Send(new { type = "join", code });
        check((await bia.RoomAsync(r => r.GetProperty("code").GetString() == code)).GetProperty("players").GetArrayLength() == 2,
            "Malformed messages do no harm and a private code works");
        bia.SendText(new string('x', 5000));
        check(await bia.ClosedAsync() == (int)WebSocketCloseStatus.MessageTooBig, "Oversized messages close the connection");
    }

    private static async Task Page(Course[] courses, Action<bool, string> check)
    {
        await using var server = await TestServer.StartAsync(courses);
        using var http = new HttpClient { BaseAddress = server.Address };
        var list = JsonSerializer.Deserialize<JsonElement>(await http.GetStringAsync("courses.json"));
        check(list.GetArrayLength() == 36 && list[0].GetProperty("surfaces")[0].GetProperty("points").GetArrayLength() == 4, "The page can load the 36 courses");
        // Only when web/ has been built: "npm run build".
        if (File.Exists(Path.Combine(server.WebRoot, "index.html")))
            check((await http.GetStringAsync("/")).Contains("<title>WiniGolf"), "The server delivers the built page");
        else Console.WriteLine("AVISO: página não compilada; a entrega dela não foi verificada.");
    }

    private static object Settings(bool isPublic = true) => new { isPublic, courseCount = 3, shuffled = false };
    private static string? Status(JsonElement room) => room.GetProperty("status").GetString();
    private static string? Active(JsonElement room) => room.GetProperty("match").GetProperty("activeId").GetString();
    private static int Turn(JsonElement room) => room.GetProperty("match").GetProperty("turn").GetInt32();

    private sealed class TestServer(WebApplication app) : IAsyncDisposable
    {
        private readonly List<TestClient> clients = [];
        public Uri Address => new(app.Urls.First());
        public string WebRoot => app.Environment.WebRootPath ?? "";
        public static async Task<TestServer> StartAsync(Course[] courses, ServerOptions? options = null)
        {
            options ??= new() { TimeScale = .01 };
            var app = Program.Build(courses, options with { Port = 0 }, "--Logging:LogLevel:Default=Error",
                "--Logging:LogLevel:Microsoft.AspNetCore=Error");
            await app.StartAsync();
            return new(app);
        }
        public async Task<TestClient> ConnectAsync(string name, string? token = null, bool takeover = false)
        {
            var client = new TestClient();
            clients.Add(client);
            await client.ConnectAsync(new Uri(app.Urls.First().Replace("http", "ws") + "/ws"));
            client.Send(new { type = "hello", protocol = Protocol.Version, name, color = "#70c0ff", token, takeover });
            var welcome = await client.NextAsync("welcome");
            client.Id = welcome.GetProperty("playerId").GetString()!; client.Token = welcome.GetProperty("token").GetString()!;
            return client;
        }
        public async Task<(TestClient Ana, TestClient Bia)> PairAsync()
        {
            var ana = await ConnectAsync("Ana"); var bia = await ConnectAsync("Bia");
            ana.Send(new { type = "create", settings = Settings() });
            bia.Send(new { type = "join", code = (await ana.RoomAsync()).GetProperty("code").GetString() });
            await bia.RoomAsync();
            return (ana, bia);
        }
        public async ValueTask DisposeAsync()
        {
            foreach (var client in clients) client.Abort();
            await app.StopAsync(); await app.DisposeAsync();
        }
    }

    private sealed class TestClient
    {
        private readonly ClientWebSocket socket = new();
        private readonly CancellationTokenSource limit = new(TimeSpan.FromSeconds(20));
        public string Id = "", Token = "";
        public Task ConnectAsync(Uri uri) => socket.ConnectAsync(uri, limit.Token);
        public void Send(object message) => SendText(JsonSerializer.Serialize(message));
        public void SendText(string text) => socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, limit.Token).GetAwaiter().GetResult();
        public void Abort() => socket.Abort();

        private async Task<JsonElement?> ReadAsync()
        {
            using var data = new MemoryStream(); var buffer = new byte[8192];
            while (true)
            {
                var part = await socket.ReceiveAsync(buffer, limit.Token);
                if (part.MessageType == WebSocketMessageType.Close) return null;
                data.Write(buffer, 0, part.Count);
                if (part.EndOfMessage) return JsonSerializer.Deserialize<JsonElement>(data.ToArray());
            }
        }
        public async Task<JsonElement> NextAsync(string type, Func<JsonElement, bool>? accept = null)
        {
            while (await ReadAsync() is { } message)
                if (message.GetProperty("type").GetString() == type && accept?.Invoke(message) != false) return message;
            throw new InvalidOperationException($"Conexão encerrada esperando \"{type}\"");
        }
        public async Task<JsonElement> RoomAsync(Func<JsonElement, bool>? accept = null) =>
            (await NextAsync("room", m => accept?.Invoke(m.GetProperty("room")) != false)).GetProperty("room");
        public async Task<int> ClosedAsync()
        {
            while (await ReadAsync() is not null) { }
            return (int)socket.CloseStatus!;
        }
    }
}

using System.Diagnostics;
using Winigolf.Physics;

namespace Winigolf.Server;

internal sealed class Room
{
    private const int AimIntervalMs = 15; // the page sends one every 50 ms
    private sealed record Entry(string Id, string Name, string Color) { public Player? Player { get; set; } }

    private readonly Lobby lobby;
    /// <summary>In order of arrival. The color is unique here and may differ from the player's favorite.</summary>
    private readonly List<(Player Player, string Color)> members = [];
    /// <summary>Everybody who started the current match, including those who left.</summary>
    private Entry[] roster = [];
    private OnlineMatch? match;
    private RoomSettings settings;
    private Lobby.Delay? timer;
    private long? deadline;
    private long shotAt;

    public string Code { get; }
    public Player Host { get; private set; }
    public RoomStatus Status { get; private set; }
    public int MemberCount => members.Count;
    public bool IsListed => settings.IsPublic && Status != RoomStatus.Finished;

    public Room(Lobby lobby, string code, Player host, RoomSettings settings)
    {
        this.lobby = lobby; this.settings = settings; Code = code; Host = host;
        Add(host);
    }

    public void Add(Player player)
    {
        members.Add((player, FreeColor(player, null)));
        player.Room = this;
        Publish();
    }

    /// <summary>The favorite color; if somebody already has it, the current one or the next free.</summary>
    private string FreeColor(Player player, string? current)
    {
        var taken = members.Where(m => m.Player != player).Select(m => m.Color).ToHashSet();
        return !taken.Contains(player.Color) ? player.Color : current ?? Protocol.Colors.First(c => !taken.Contains(c));
    }

    public void RefreshProfile(Player player)
    {
        // Names and colors are frozen during a match, where they identify the balls.
        if (Status != RoomStatus.Waiting) return;
        var index = members.FindIndex(m => m.Player == player);
        members[index] = (player, FreeColor(player, members[index].Color));
        Publish();
    }

    public void Remove(Player player)
    {
        if (members.RemoveAll(m => m.Player == player) == 0) return;
        player.Room = null;
        if (roster.FirstOrDefault(e => e.Player == player) is { } entry) entry.Player = null;
        if (members.Count == 0) { StopTimer(); lobby.Forget(this); lobby.RoomsChanged(); return; }
        if (Host == player) Host = members.Select(m => m.Player).FirstOrDefault(p => p.Connection is not null) ?? members[0].Player;
        if (match is not null && Status == RoomStatus.Playing)
        {
            var turn = match.Turn;
            match.Leave(player.Id);
            if (match.Over) Finish();
            else if (match.Turn != turn) BeginTurn();
            // With a single player left there is nobody to keep waiting.
            else if (match.Phase == Phase.Aim && match.PresentCount == 1) StopTimer();
        }
        Publish();
    }

    public void Change(RoomSettings value)
    {
        if (Status != RoomStatus.Waiting) return;
        settings = value;
        Publish();
    }

    public void Start()
    {
        if (Status != RoomStatus.Waiting) return;
        var courses = lobby.Courses.ToArray();
        if (settings.Shuffled) Random.Shared.Shuffle(courses);
        roster = members.Select(m => new Entry(m.Player.Id, m.Player.Name, m.Color) { Player = m.Player }).ToArray();
        match = new OnlineMatch(courses[..settings.CourseCount], roster.Select(e => e.Id));
        Status = RoomStatus.Playing;
        BeginTurn();
        Publish();
    }

    public void Again()
    {
        if (Status != RoomStatus.Finished) return;
        Status = RoomStatus.Waiting; match = null; roster = [];
        for (var i = 0; i < members.Count; i++) members[i] = (members[i].Player, FreeColor(members[i].Player, members[i].Color));
        Publish();
    }

    public void Aim(Player player, AimMessage aim)
    {
        if (match is not { Phase: Phase.Aim } || match.Turn != aim.Turn || match.Active.Id != player.Id) return;
        // Giving up the aim (zero) must always arrive, or the line would stay on the other screens.
        if ((aim.X != 0 || aim.Y != 0) && Stopwatch.GetElapsedTime(player.LastAimAt).TotalMilliseconds < AimIntervalMs) return;
        player.LastAimAt = Stopwatch.GetTimestamp();
        var message = Protocol.Encode(aim);
        foreach (var (other, _) in members) if (other != player) other.Connection?.Send(message);
    }

    public void Shoot(Player player, AimMessage pull)
    {
        if (match is null || Status != RoomStatus.Playing) return;
        if (!match.Shoot(player.Id, pull.Turn, pull.X, pull.Y))
        {
            player.Send(new RoomMessage(View())); // stale screen: bring it up to date
            return;
        }
        shotAt = Stopwatch.GetTimestamp();
        After(match.ShotSeconds, () => { match.SettleShot(); Rest(); });
        var shot = Protocol.Encode(match.DescribeShot(0)!);
        foreach (var (member, _) in members) member.Connection?.Send(shot);
        Publish();
    }

    /// <summary>Brings a page that just connected up to date, including a ball that is already rolling.</summary>
    public void Resume(Player player)
    {
        if (match?.DescribeShot(Stopwatch.GetElapsedTime(shotAt).TotalMilliseconds) is { } shot) player.Send(shot);
        Publish();
    }

    private void BeginTurn()
    {
        StopTimer();
        if (match!.PresentCount < 2) return;
        var milliseconds = lobby.Options.TurnSeconds * 1000;
        deadline = Stopwatch.GetTimestamp() + (long)(milliseconds / 1000 * Stopwatch.Frequency);
        timer = new Lobby.Delay(lobby, milliseconds, () => { deadline = null; match.TimeOut(); Rest(); });
    }

    private void Rest()
    {
        After(match!.SettledSeconds, () =>
        {
            match.Advance();
            if (match.Over) Finish(); else BeginTurn();
            Publish();
        });
        Publish();
    }

    private void Finish() { StopTimer(); Status = RoomStatus.Finished; }

    private void After(double seconds, Action action)
    {
        StopTimer();
        timer = new Lobby.Delay(lobby, seconds * 1000 * lobby.Options.TimeScale, action);
    }

    private void StopTimer() { timer?.Cancel(); timer = null; deadline = null; }

    public void Publish()
    {
        var message = Protocol.Encode(new RoomMessage(View()));
        foreach (var (player, _) in members) player.Connection?.Send(message);
        lobby.RoomsChanged();
    }

    private RoomView View()
    {
        double? remaining = deadline is { } end
            ? Math.Max(0, (end - Stopwatch.GetTimestamp()) * 1000.0 / Stopwatch.Frequency) : null;
        var players = match is null
            ? members.Select(m => new PlayerView(m.Player.Id, m.Player.Name, m.Color, m.Player.Connection is not null, false,
                0, 0, 0, 0, false, false, [])).ToArray()
            : match.Seats.Select(seat =>
            {
                var entry = roster.First(e => e.Id == seat.Id);
                var session = seat.Session;
                var ball = session.Ball;
                var (x, y) = (ball.Position.X, ball.Position.Y);
                return new PlayerView(entry.Id, entry.Name, entry.Color, entry.Player?.Connection is not null, entry.Player is null,
                    Math.Round(x, 2), Math.Round(y, 2), Math.Round(session.Course.GetSurface(ball.SurfaceId).Height(x, y), 2),
                    session.Strokes, seat.Captured, session.Completed,
                    match.Courses.Select(c => session.Scores.TryGetValue(c.Id, out var score) ? score : (int?)null).ToArray());
            }).ToArray();
        return new(Code, Host.Id, Status, settings, players, match?.View(remaining));
    }

    public RoomSummary Summary() => new(Code, Host.Name, members.Count, settings.CourseCount, Status);
}

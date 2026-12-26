using System.Text.Json;
using System.Text.Json.Serialization;

namespace Winigolf.Server;

// Messages from the server. web/src/protocol.ts mirrors these types: change both, and bump
// Version whenever an old page can no longer talk to a new server.
internal static class Protocol
{
    public const int Version = 1;
    public const int MaxPlayers = 6;
    public const int MaxName = 18;
    public const int CloseReplaced = 4001;
    public const int CloseOutdated = 4002;
    public static readonly int[] CourseCounts = [3, 6, 12, 18, 36];
    // The first six are the colors of the desktop version.
    public static readonly string[] Colors = ["#f5d362", "#70c0ff", "#f98b97", "#a4e19a", "#c39ff6", "#ffad6c",
        "#f8f9e9", "#4fd8c9", "#ff6b5e", "#f58fd0", "#5f7dff", "#b98a5e"];

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) }
    };
    public static byte[] Encode(object message) => JsonSerializer.SerializeToUtf8Bytes(message, message.GetType(), Json);
}

internal enum RoomStatus { Waiting, Playing, Finished }
// Aim: the active player may shoot. Shot: ball rolling. Settled: pause before the next turn.
internal enum Phase { Aim, Shot, Settled }
internal enum ShotOutcome { Captured, Stopped, BounceLimit }

internal sealed record RoomSettings(bool IsPublic, int CourseCount, bool Shuffled);
internal sealed record RoomSummary(string Code, string Host, int Players, int CourseCount, RoomStatus Status);
internal sealed record PlayerView(string Id, string Name, string Color, bool Connected, bool Left,
    double X, double Y, double Z, int Strokes, bool Captured, bool Completed, IReadOnlyList<int?> Scores);
internal sealed record MatchView(IReadOnlyList<int> Courses, int Hole, string ActiveId, Phase Phase, int Turn,
    double Yaw, double YawDelta, double? RemainingMs, bool TimedOut);
internal sealed record RoomView(string Code, string HostId, RoomStatus Status, RoomSettings Settings,
    IReadOnlyList<PlayerView> Players, MatchView? Match);

internal sealed record WelcomeMessage(string PlayerId, string Token) { public string Type => "welcome"; public int Protocol => Server.Protocol.Version; }
internal sealed record RoomsMessage(IReadOnlyList<RoomSummary> Rooms) { public string Type => "rooms"; }
internal sealed record RoomMessage(RoomView Room) { public string Type => "room"; }
internal sealed record LeftMessage { public string Type => "left"; }
internal sealed record ErrorMessage(string Message) { public string Type => "error"; }
/// <summary>Pull vector on the course; zero when the player gave up the aim.</summary>
internal sealed record AimMessage(int Turn, double X, double Y) { public string Type => "aim"; }
/// <summary>
/// A whole trajectory already decided by the server: x, y, z of every 20 ms step, one after the other.
/// The page only plays it. EndVx/EndVy feed the animation of the ball falling into the cup.
/// </summary>
internal sealed record ShotMessage(int Turn, string PlayerId, IReadOnlyList<double> Path, IReadOnlyList<int> Bounces,
    int? NearMiss, ShotOutcome Outcome, int Strokes, int Penalty, double EndVx, double EndVy, double Strength, double ElapsedMs)
{ public string Type => "shot"; }

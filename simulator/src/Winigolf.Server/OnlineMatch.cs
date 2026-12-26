using Winigolf.Game;
using Winigolf.Physics;

namespace Winigolf.Server;

internal sealed class Seat(string id, Course[] courses)
{
    public string Id { get; } = id;
    public GameSession Session { get; } = new(courses);
    public bool Left { get; set; }
    public bool Captured => Session.Outcome == EndReason.Captured;
}

/// <summary>
/// Turn rules of LocalMatch plus what a public match needs: people leaving and a turn clock.
/// It has no clock of its own; Room calls SettleShot, Advance and TimeOut at the right time.
/// </summary>
internal sealed class OnlineMatch
{
    private const int MaxSteps = 6000;
    private const double MaxPull = 250; // limit of ShotMode.Mode1
    private readonly Random random;
    private int active;

    public Course[] Courses { get; }
    /// <summary>In playing order, which changes at every course.</summary>
    public IReadOnlyList<Seat> Seats { get; private set; }
    public int Hole { get; private set; }
    public Phase Phase { get; private set; }
    /// <summary>Changes whenever somebody new may shoot; aims and shots must quote it.</summary>
    public int Turn { get; private set; } = 1;
    public bool Over { get; private set; }
    public bool TimedOut { get; private set; }
    /// <summary>Camera direction, shared so that everybody sees the same view. Never enters the physics.</summary>
    public double Yaw { get; private set; } = -.35;
    public double YawDelta { get; private set; }
    /// <summary>Strength of the last shot, 0 to 100.</summary>
    private double strength;

    public Course Course => Courses[Hole];
    public Seat Active => Seats[active];
    public int PresentCount => Seats.Count(s => !s.Left);

    public OnlineMatch(Course[] courses, IEnumerable<string> playerIds, Random? random = null)
    {
        Courses = courses; this.random = random ?? Random.Shared;
        Seats = playerIds.Select(id => new Seat(id, courses)).ToArray();
        if (courses.Length == 0 || Seats.Count == 0) throw new ArgumentException("A partida precisa de pistas e jogadores.");
        RotateCamera();
    }

    /// <summary>
    /// The pull is a vector on the course, not on the screen, so that the same aim has the same
    /// strength for everybody, whatever the camera or screen size. Returns false if refused.
    /// </summary>
    public bool Shoot(string playerId, int turn, double pullX, double pullY)
    {
        if (Over || Phase != Phase.Aim || turn != Turn || Active.Id != playerId) return false;
        var length = Math.Sqrt(pullX * pullX + pullY * pullY);
        if (!double.IsFinite(length) || length < 5) return false;
        // Without yaw or tilt the engine reads the drag directly in course axes (screen y points down).
        var impulse = Aim.FromDrag(pullX, -pullY, ShotMode.Mode1, 0, 0);
        strength = Math.Min(100, length / MaxPull * 100);
        var session = Active.Session;
        var trial = Simulator.Run(session.Course, session.Ball with { Velocity = impulse, BounceCount = 0 },
            MaxSteps, session.Strokes, session.Policy);
        // The desktop asks to restart the course here. Online, the stroke counts and the ball stays.
        if (trial.Reason is EndReason.GeometryResolutionFailed or EndReason.SimulationLimitReached) session.ForfeitStroke();
        else session.Shoot(impulse);
        Phase = Phase.Shot;
        return true;
    }

    public double ShotSeconds => Active.Session.Shot is { } shot ? shot.Steps * Simulator.StepSeconds : 0;

    /// <summary>The ball came to rest: only now the result reaches the scoreboard.</summary>
    public void SettleShot()
    {
        if (Phase != Phase.Shot) return;
        Active.Session.Advance(ShotSeconds + 1);
        Phase = Phase.Settled;
    }

    public void TimeOut()
    {
        if (Over || Phase != Phase.Aim) return;
        Active.Session.ForfeitStroke(); Active.Session.Advance(1);
        TimedOut = true; Phase = Phase.Settled;
    }

    /// <summary>How long the result stays on screen, as in LocalMatch and GameConfig.</summary>
    public double SettledSeconds => Active.Captured ? Active.Session.Strokes < Course.Par ? 3 : 2
        : Active.Session.Completed ? 2 : .5;

    public void Advance()
    {
        if (!Over && Phase == Phase.Settled) NextTurn();
    }

    public void Leave(string playerId)
    {
        var seat = Seats.FirstOrDefault(s => s.Id == playerId);
        if (seat is null || seat.Left) return;
        seat.Left = true;
        if (Over) return;
        if (PresentCount == 0) { Over = true; return; }
        if (seat == Active) NextTurn();
    }

    private void NextTurn()
    {
        Phase = Phase.Aim; TimedOut = false; Turn++;
        var first = active + 1;
        if (Seats.All(s => s.Left || s.Session.Completed))
        {
            if (Hole + 1 >= Courses.Length) { Over = true; return; }
            Hole++;
            // Fewest strokes so far play first; ties keep the order they had.
            Seats = Seats.OrderBy(s => s.Left).ThenBy(s => s.Session.Scores.Values.Sum()).ToArray();
            foreach (var seat in Seats) seat.Session.Select(Hole);
            first = 0;
        }
        for (var offset = 0; offset < Seats.Count; offset++)
        {
            var index = (first + offset) % Seats.Count;
            if (Seats[index].Left || Seats[index].Session.Completed) continue;
            active = index;
            break;
        }
        RotateCamera();
    }

    // 20 to 180 degrees either way, as SceneCamera.BeginTurn.
    private void RotateCamera()
    {
        YawDelta = (random.Next(2) == 0 ? -1 : 1) * random.Next(10, 91) * 2 * Math.PI / 180;
        Yaw += YawDelta;
    }

    public ShotMessage? DescribeShot(double elapsedMs)
    {
        if (Active.Session.Shot is not { } shot || Phase == Phase.Aim || TimedOut) return null;
        var target = Course.Target;
        var path = new double[shot.Frames.Count * 3];
        int? nearMiss = null;
        for (var i = 0; i < shot.Frames.Count; i++)
        {
            var (position, velocity, surface, _) = shot.Frames[i].State;
            path[i * 3] = Math.Round(position.X, 2); path[i * 3 + 1] = Math.Round(position.Y, 2);
            // Rest the ball on the ramp instead of showing the legacy one-step z lag.
            path[i * 3 + 2] = Math.Round(Course.GetSurface(surface).Height(position.X, position.Y), 2);
            if (nearMiss is null && Math.Abs(position.X - target.X) < 8 && Math.Abs(position.Y - target.Y) < 8 &&
                (Math.Abs(velocity.X) >= 2 || Math.Abs(velocity.Y) >= 2)) nearMiss = i;
        }
        var bounces = shot.Frames.Where(f => f.Events.Any(e => e.Kind == "WallBounce")).Select(f => f.Step).ToArray();
        return new ShotMessage(Turn, Active.Id, path, bounces, nearMiss, shot.Reason switch
        {
            EndReason.Captured => ShotOutcome.Captured, EndReason.BounceLimitReset => ShotOutcome.BounceLimit,
            _ => ShotOutcome.Stopped
        }, shot.StrokeCount, shot.Penalty, shot.FinalState.Velocity.X, shot.FinalState.Velocity.Y, Math.Round(strength, 1), elapsedMs);
    }

    public MatchView View(double? remainingMs) => new(Courses.Select(c => c.Id).ToArray(), Hole, Active.Id, Phase, Turn,
        Yaw, YawDelta, remainingMs, TimedOut);
}

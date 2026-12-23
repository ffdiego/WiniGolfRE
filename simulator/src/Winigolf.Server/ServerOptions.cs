namespace Winigolf.Server;

/// <summary>Section "Server" of appsettings.json; WINIGOLF_Server__Port and so on override it.</summary>
public sealed record ServerOptions
{
    public int Port { get; init; } = 8080;
    /// <summary>Time to shoot in matches with more than one player.</summary>
    public double TurnSeconds { get; init; } = 60;
    /// <summary>How long a dropped player keeps the seat.</summary>
    public double ReconnectSeconds { get; init; } = 90;
    public int MaxRooms { get; init; } = 500;
    /// <summary>Multiplies the waits of a match. Only the automatic checks change it.</summary>
    public double TimeScale { get; init; } = 1;

    public void Validate()
    {
        if (Port is < 0 or > 65535) throw new ArgumentOutOfRangeException(nameof(Port));
        if (!(TurnSeconds > 0) || !(ReconnectSeconds > 0) || !(TimeScale > 0) || MaxRooms < 1)
            throw new ArgumentException("Tempos e limites do servidor precisam ser positivos.");
    }
}

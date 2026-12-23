using System.IO.Compression;
using Microsoft.AspNetCore.ResponseCompression;
using Winigolf.Physics;

namespace Winigolf.Server;

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        var courses = CourseCatalog.Load(Path.Combine(AppContext.BaseDirectory, "courses"));
        if (args is ["--self-test", ..]) return await ServerChecks.RunAsync(courses);
        await using var app = Build(courses, null, args);
        await app.RunAsync();
        return 0;
    }

    /// <summary>Serves the page (wwwroot, made by "npm run build" in web/), the courses and the WebSocket.</summary>
    public static WebApplication Build(Course[] courses, ServerOptions? options = null, params string[] args)
    {
        // Published, the page lives beside the program; with "dotnet run", in the project folder.
        var published = Directory.Exists(Path.Combine(AppContext.BaseDirectory, "wwwroot"));
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        { Args = args, ContentRootPath = published ? AppContext.BaseDirectory : null });
        builder.Configuration.AddEnvironmentVariables("WINIGOLF_");
        options ??= builder.Configuration.GetSection("Server").Get<ServerOptions>() ?? new ServerOptions();
        options.Validate();
        builder.WebHost.UseUrls($"http://{(options.Port == 0 ? "127.0.0.1" : "*")}:{options.Port}");
        builder.WebHost.ConfigureKestrel(kestrel => kestrel.AddServerHeader = false);
        // Everything compressed here is public and equal for everybody, so BREACH does not apply.
        builder.Services.AddResponseCompression(c => c.EnableForHttps = true);
        builder.Services.Configure<BrotliCompressionProviderOptions>(c => c.Level = CompressionLevel.Optimal);
        var app = builder.Build();

        var lobby = new Lobby(courses, options, app.Logger);
        var loop = lobby.RunAsync();
        app.Lifetime.ApplicationStopped.Register(lobby.Dispose);

        app.UseResponseCompression();
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(15), KeepAliveTimeout = TimeSpan.FromSeconds(15) });
        app.UseDefaultFiles();
        app.UseStaticFiles(new StaticFileOptions
        {
            // Vite puts a hash of the content in the names under /assets.
            OnPrepareResponse = c => c.Context.Response.Headers.CacheControl =
                c.Context.Request.Path.StartsWithSegments("/assets") ? "public, max-age=31536000, immutable" : "no-cache"
        });
        var (body, tag) = CourseCatalog.ForPage(courses);
        app.MapGet("/courses.json", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-cache";
            return Results.Bytes(body, "application/json", entityTag: new(tag));
        });
        app.MapGet("/health", () => "ok");
        // A route for "/" would win over the static files, so it only exists without a page.
        if (!app.Environment.WebRootFileProvider.GetFileInfo("index.html").Exists)
            app.MapGet("/", () => Results.Text("Página não compilada: rode \"npm run build\" em web/.", statusCode: 404));
        app.Map("/ws", async (HttpContext context) =>
        {
            if (!context.WebSockets.IsWebSocketRequest) { context.Response.StatusCode = StatusCodes.Status400BadRequest; return; }
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, app.Lifetime.ApplicationStopping);
            await new Connection(socket, lobby).RunAsync(stop.Token);
        });
        return app;
    }
}

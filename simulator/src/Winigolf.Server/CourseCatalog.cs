using System.Security.Cryptography;
using Winigolf.Physics;

namespace Winigolf.Server;

internal static class CourseCatalog
{
    public static Course[] Load(string directory)
    {
        var courses = Directory.GetFiles(directory, "*.json").Select(Course.Load).OrderBy(c => c.Id).ToArray();
        if (courses.Length != 36) throw new InvalidDataException("São necessários os 36 campos extraídos.");
        return courses;
    }

    /// <summary>Only what the page needs to draw, without the evidence kept in docs/dados.</summary>
    public static (byte[] Body, string Tag) ForPage(IEnumerable<Course> courses)
    {
        static double[] Point(Vector3 p) => [p.X, p.Y, p.Z];
        var body = Protocol.Encode(courses.Select(c => new
        {
            c.Id, c.Name, c.Par, Start = Point(c.Start), Target = Point(c.Target),
            Surfaces = c.Surfaces.Select(s => new { Points = s.VertexIds.Select(v => Point(c.Vertices[v])), Ids = s.VertexIds, s.Neighbors })
        }).ToArray());
        return (body, '"' + Convert.ToHexString(SHA256.HashData(body))[..16] + '"');
    }
}

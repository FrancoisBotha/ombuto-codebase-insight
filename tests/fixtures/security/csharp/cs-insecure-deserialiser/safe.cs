using System.IO;
using System.Text.Json;

public record Session(string User, long Expires);

public class SessionStore
{
    public Session Load(Stream stream)
    {
        return JsonSerializer.Deserialize<Session>(stream);
    }
}

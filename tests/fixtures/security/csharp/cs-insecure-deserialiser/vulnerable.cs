using System.IO;
using System.Runtime.Serialization.Formatters.Binary;
using System.Web.UI;

public class SessionStore
{
    public object Load(Stream stream)
    {
        var formatter = new BinaryFormatter(); // expect-match
        return formatter.Deserialize(stream);
    }

    public object View(string state)
    {
        return new LosFormatter().Deserialize(state); // expect-match
    }
}

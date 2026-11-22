using Newtonsoft.Json;
using System.Web.Script.Serialization;

public class Codec
{
    public object Read(string json)
    {
        var settings = new JsonSerializerSettings { TypeNameHandling = TypeNameHandling.All }; // expect-match
        return JsonConvert.DeserializeObject(json, settings);
    }

    public object Legacy(string json)
    {
        var serializer = new JavaScriptSerializer(new SimpleTypeResolver()); // expect-match
        return serializer.DeserializeObject(json);
    }
}

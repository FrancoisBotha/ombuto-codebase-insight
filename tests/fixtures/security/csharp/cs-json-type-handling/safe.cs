using Newtonsoft.Json;

public class Codec
{
    public Order Read(string json)
    {
        var settings = new JsonSerializerSettings { TypeNameHandling = TypeNameHandling.None };
        return JsonConvert.DeserializeObject<Order>(json, settings);
    }
}

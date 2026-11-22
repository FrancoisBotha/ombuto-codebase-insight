using System.Net;
using System.Net.Http;

public class Clients
{
    public HttpClient Insecure()
    {
        var handler = new HttpClientHandler();
        handler.ServerCertificateCustomValidationCallback = (msg, cert, chain, errors) => true; // expect-match
        return new HttpClient(handler);
    }

    public void Global()
    {
        ServicePointManager.ServerCertificateValidationCallback += (s, c, ch, e) => { return true; }; // expect-match
    }

    public HttpClientHandler Dangerous()
    {
        return new HttpClientHandler
        {
            ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator, // expect-match
        };
    }
}

using System.Net.Http;
using System.Net.Security;

public class Clients
{
    public HttpClient Pinned(string thumbprint)
    {
        var handler = new HttpClientHandler();
        handler.ServerCertificateCustomValidationCallback = (msg, cert, chain, errors) =>
            errors == SslPolicyErrors.None || cert?.Thumbprint == thumbprint;
        return new HttpClient(handler);
    }
}

using System.Net.Http;
using Microsoft.AspNetCore.Mvc;

public class PreviewController : Controller
{
    private readonly HttpClient _http;

    [HttpGet("preview")]
    public async Task<string> Preview([FromQuery] string url)
    {
        return await _http.GetStringAsync(url); // expect-match
    }

    public async Task<object> Fetch()
    {
        return await _http.GetAsync(new Uri(Request.Query["target"])); // expect-match
    }
}

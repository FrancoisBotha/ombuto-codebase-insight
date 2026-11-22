using System.Net.Http;
using Microsoft.AspNetCore.Mvc;

public class PreviewController : Controller
{
    private readonly HttpClient _http;

    [HttpGet("weather")]
    public async Task<string> Weather([FromQuery] string city)
    {
        return await _http.GetStringAsync($"https://api.weather.example/v1/{city}");
    }

    public async Task<string> Configured(string baseUrl)
    {
        return await _http.GetStringAsync(baseUrl);
    }
}

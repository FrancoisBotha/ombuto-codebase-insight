using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Mvc;

namespace Shop.Api;

[ApiController]
[Route("api/[controller]")]
public class ProductsController : ControllerBase
{
    [HttpGet]
    public IActionResult List() => Ok();

    [HttpGet("{id}")]
    public IActionResult Get(int id) => Ok();

    [HttpPost]
    public IActionResult Create(Product p) => Ok();

    [HttpPut("{id}"), HttpPatch("{id}")]
    public IActionResult Update(int id) => Ok();

    [HttpDelete("{id}")]
    public IActionResult Delete(int id) => Ok();

    [HttpGet("/absolute/ping")]
    public IActionResult Ping() => Ok();

    [Route("search")]
    [HttpPost]
    public IActionResult Search() => Ok();

    public void NotAnAction() { }
}

[Route("v2/orders")]
public class OrdersController : Controller
{
    [HttpGet("{id:int}")]
    public IActionResult Find(int id) => Ok();

    [HttpPost("[action]")]
    public IActionResult Submit() => Ok();
}

public static class Endpoints
{
    public static void Map(WebApplication app)
    {
        app.MapGet("/health", () => "ok");
        app.MapPost("/login", Login);
        var api = app.MapGroup("/api");
        var items = api.MapGroup("items");
        items.MapGet("/", ListItems);
        items.MapPut("/{id}", (int id) => Results.Ok());
        items.MapDelete("{id}", DeleteItem);
        app.MapMethods("/opts", new[] { "OPTIONS", "HEAD" }, () => "x");
    }

    static string Login() => "token";
    static string ListItems() => "items";
    static string DeleteItem(int id) => "gone";
}

using System.Diagnostics;
using Microsoft.AspNetCore.Mvc;

public class ToolsController : Controller
{
    [HttpPost("open")]
    public IActionResult Open([FromQuery] string path)
    {
        Process.Start(path); // expect-match
        return Ok();
    }

    public void Run(string tool, string args)
    {
        Process.Start(tool, args); // expect-match
    }
}

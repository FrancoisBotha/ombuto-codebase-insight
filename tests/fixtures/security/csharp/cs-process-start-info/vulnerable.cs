using System.Diagnostics;
using Microsoft.AspNetCore.Mvc;

public class ConvertController : Controller
{
    [HttpPost("convert")]
    public IActionResult Convert([FromForm] string file)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "cmd.exe",
            Arguments = $"/c convert {file} out.pdf", // expect-match
        };
        Process.Start(psi);
        return Ok();
    }

    public void Zip(string folder)
    {
        var psi = new ProcessStartInfo("7z", "a out.zip " + folder); // expect-match
        Process.Start(psi);
    }
}

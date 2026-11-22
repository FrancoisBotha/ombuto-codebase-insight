using System.IO;
using Microsoft.AspNetCore.Mvc;

public class FilesController : Controller
{
    private readonly string _root = "/srv/files";

    public byte[] Template(string configured)
    {
        return File.ReadAllBytes(Path.Combine(_root, configured));
    }

    [HttpGet("logo")]
    public IActionResult Logo()
    {
        return PhysicalFile("/srv/static/logo.png", "image/png");
    }
}

using System.IO;
using Microsoft.AspNetCore.Mvc;

public class FilesController : Controller
{
    [HttpGet("files/{name}")]
    public IActionResult Get(string name)
    {
        var bytes = System.IO.File.ReadAllBytes(Path.Combine("/srv/files", name)); // expect-match
        return File(bytes, "application/octet-stream");
    }

    public IActionResult Download()
    {
        var file = Request.Query["file"];
        return PhysicalFile("/srv/uploads/" + file, "application/pdf"); // expect-match
    }

    [HttpDelete("files")]
    public void Delete([FromBody] FileRequest req)
    {
        File.Delete(req.Path); // expect-match
    }
}

using Microsoft.AspNetCore.Mvc;

public class AccountController : Controller
{
    [HttpPost("login")]
    public IActionResult Login(string returnUrl)
    {
        return LocalRedirect(returnUrl);
    }

    public IActionResult Home()
    {
        return Redirect("/home");
    }
}

using Microsoft.AspNetCore.Mvc;

public class AccountController : Controller
{
    [HttpPost("login")]
    public IActionResult Login(string returnUrl)
    {
        return Redirect(returnUrl); // expect-match
    }

    public void Legacy()
    {
        Response.Redirect(Request.Query["next"]); // expect-match
    }
}

using Dapper;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

public class UsersController : Controller
{
    private readonly AppDb _db;
    private readonly SqlConnection _conn;

    [HttpGet("users")]
    public IActionResult Find(string name)
    {
        var users = _db.Users.FromSqlRaw($"SELECT * FROM Users WHERE Name = '{name}'").ToList(); // expect-match
        return Ok(users);
    }

    public void Remove(string id)
    {
        using var cmd = new SqlCommand("DELETE FROM Users WHERE Id = " + id, _conn); // expect-match
        cmd.ExecuteNonQuery();
    }

    public object Recent(string table)
    {
        return _conn.Query<User>(string.Format("SELECT * FROM {0} WHERE Active = 1", table)); // expect-match
    }
}

using Dapper;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

public class UsersController : Controller
{
    private const string ById = "SELECT * FROM Users WHERE Id = @id";
    private readonly AppDb _db;
    private readonly SqlConnection _conn;

    [HttpGet("users")]
    public IActionResult Find(string name)
    {
        var users = _db.Users.FromSqlInterpolated($"SELECT * FROM Users WHERE Name = {name}").ToList();
        return Ok(users);
    }

    public void Remove(int id)
    {
        using var cmd = new SqlCommand("DELETE FROM Users WHERE Id = @id", _conn);
        cmd.Parameters.Add(new SqlParameter("@id", id));
        cmd.ExecuteNonQuery();
    }

    public object One(int id)
    {
        return _conn.QueryFirstOrDefault<User>(ById, new { id });
    }
}

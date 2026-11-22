using System.Data.SqlClient;

public class Reports
{
    public void Run(SqlConnection conn, string region)
    {
        var cmd = conn.CreateCommand();
        cmd.CommandText = $"SELECT * FROM Sales WHERE Region = '{region}'"; // expect-match
        cmd.ExecuteReader();
    }

    public SqlCommand Build(string user)
    {
        return new SqlCommand
        {
            CommandText = "SELECT * FROM Orders WHERE Owner = '" + user + "'", // expect-match
        };
    }
}

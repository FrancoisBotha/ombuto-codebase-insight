using System.Data.SqlClient;

public class Reports
{
    public void Run(SqlConnection conn, string region)
    {
        var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT * FROM Sales WHERE Region = @region";
        cmd.Parameters.AddWithValue("@region", region);
        cmd.ExecuteReader();
    }
}

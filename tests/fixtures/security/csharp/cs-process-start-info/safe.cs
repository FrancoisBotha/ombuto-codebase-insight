using System.Diagnostics;

public class ConvertController
{
    public void Convert(string file)
    {
        var psi = new ProcessStartInfo { FileName = "convert" };
        psi.ArgumentList.Add(file);
        psi.ArgumentList.Add("out.pdf");
        Process.Start(psi);
    }

    public void Version()
    {
        var psi = new ProcessStartInfo("git", "--version");
        Process.Start(psi);
    }
}

using System.Diagnostics;

public class ToolsController
{
    public void Notepad()
    {
        Process.Start("notepad.exe");
    }

    public void Worker(Worker w, string job)
    {
        w.Start(job);
    }
}

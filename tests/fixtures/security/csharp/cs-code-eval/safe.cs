using Microsoft.CodeAnalysis.CSharp.Scripting;

public class Globals { public int A; public int B; }

public class CalcController
{
    public async Task<object> Sum(int a, int b)
    {
        return await CSharpScript.EvaluateAsync<int>("A + B", globals: new Globals { A = a, B = b });
    }
}

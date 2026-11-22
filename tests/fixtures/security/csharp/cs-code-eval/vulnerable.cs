using System.CodeDom.Compiler;
using Microsoft.CodeAnalysis.CSharp.Scripting;
using Microsoft.AspNetCore.Mvc;

public class CalcController : Controller
{
    [HttpGet("calc")]
    public async Task<object> Calc([FromQuery] string expr)
    {
        return await CSharpScript.EvaluateAsync(expr); // expect-match
    }

    public object Build(CodeDomProvider provider, CompilerParameters options, string code)
    {
        return provider.CompileAssemblyFromSource(options, code); // expect-match
    }
}

using System;

public class Tokens
{
    private readonly Random _rng = new Random();

    public string ResetToken()
    {
        var token = _rng.Next().ToString("x8"); // expect-match
        return token;
    }

    public int SessionId()
    {
        int sessionId = new Random().Next(); // expect-match
        return sessionId;
    }
}

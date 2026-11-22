using System;
using System.Security.Cryptography;

public class Tokens
{
    public string ResetToken()
    {
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        return token;
    }

    public int Dice()
    {
        var roll = new Random().Next(1, 7);
        return roll;
    }
}

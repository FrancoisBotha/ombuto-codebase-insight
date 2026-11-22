using System.Security.Cryptography;

public class Hashes
{
    public byte[] Sha256(byte[] data)
    {
        return SHA256.HashData(data);
    }

    public byte[] Sha512(byte[] data)
    {
        using var sha = SHA512.Create();
        return sha.ComputeHash(data);
    }
}

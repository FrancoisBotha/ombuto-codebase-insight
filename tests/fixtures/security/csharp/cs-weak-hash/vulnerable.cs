using System.Security.Cryptography;

public class Hashes
{
    public byte[] Md5(byte[] data)
    {
        using var md5 = MD5.Create(); // expect-match
        return md5.ComputeHash(data);
    }

    public byte[] Sha1(byte[] data)
    {
        return SHA1.HashData(data); // expect-match
    }

    public HashAlgorithm Legacy()
    {
        return new SHA1Managed(); // expect-match
    }
}

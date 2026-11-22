using System.Security.Cryptography;

public class Crypto
{
    public AesGcm Gcm(byte[] key)
    {
        return new AesGcm(key, 16);
    }

    public SymmetricAlgorithm Cbc()
    {
        var aes = Aes.Create();
        aes.Mode = CipherMode.CBC;
        return aes;
    }
}

using System.Security.Cryptography;

public class Crypto
{
    public SymmetricAlgorithm Des()
    {
        return DES.Create(); // expect-match
    }

    public SymmetricAlgorithm Ecb()
    {
        var aes = Aes.Create();
        aes.Mode = CipherMode.ECB; // expect-match
        return aes;
    }

    public SymmetricAlgorithm Triple()
    {
        return new TripleDESCryptoServiceProvider(); // expect-match
    }
}

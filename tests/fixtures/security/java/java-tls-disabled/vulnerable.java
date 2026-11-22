import java.security.cert.X509Certificate;
import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSession;
import javax.net.ssl.X509TrustManager;
import org.apache.http.conn.ssl.NoopHostnameVerifier;

class TrustAll implements X509TrustManager {
  public void checkClientTrusted(X509Certificate[] chain, String authType) {}
  public void checkServerTrusted(X509Certificate[] chain, String authType) {} // expect-match
  public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
}

class AnyHost implements HostnameVerifier {
  public boolean verify(String host, SSLSession session) { return true; } // expect-match
}

class Setup {
  void insecure(HttpsURLConnection conn) {
    conn.setHostnameVerifier((host, session) -> true); // expect-match
    Object v = NoopHostnameVerifier.INSTANCE; // expect-match
  }
}

// Safe counterpart for rs-tls-disabled: verification stays on.
use openssl::ssl::{SslConnector, SslMethod, SslVerifyMode};

fn client(ca: reqwest::Certificate) -> reqwest::Client {
    reqwest::Client::builder()
        .add_root_certificate(ca)
        .danger_accept_invalid_certs(false)
        .build()
        .unwrap()
}

fn connector() {
    let mut b = SslConnector::builder(SslMethod::tls()).unwrap();
    b.set_verify(SslVerifyMode::PEER);
}

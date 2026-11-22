// Fixture for rs-tls-disabled. Never executed.
use openssl::ssl::{SslConnector, SslMethod, SslVerifyMode};

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .danger_accept_invalid_certs(true) // expect-match
        .build()
        .unwrap()
}

fn connector() {
    let mut b = SslConnector::builder(SslMethod::tls()).unwrap();
    b.set_verify(SslVerifyMode::NONE); // expect-match
}

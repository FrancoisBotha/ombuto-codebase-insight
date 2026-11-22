// Fixture for rs-weak-hash. Never executed.
use sha1::{Digest, Sha1};

fn fingerprint(data: &[u8]) -> String {
    let d = md5::compute(data); // expect-match
    let mut h = Sha1::new(); // expect-match
    h.update(data);
    format!("{:x}", d)
}

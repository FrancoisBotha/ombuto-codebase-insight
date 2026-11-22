// Safe counterpart for rs-weak-hash: SHA-256.
use sha2::{Digest, Sha256};

fn fingerprint(data: &[u8]) -> Vec<u8> {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize().to_vec()
}

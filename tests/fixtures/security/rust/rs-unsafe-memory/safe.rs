// Safe counterpart for rs-unsafe-memory: safe APIs, and an unsafe block with none of the listed operations.
fn bytes(v: &[u8], n: usize) -> &[u8] {
    &v[..n]
}

fn cast(x: u32) -> f32 {
    f32::from_bits(x)
}

fn grow(v: &mut Vec<u8>, n: usize) {
    v.resize(n, 0);
}

fn first(v: &[u8]) -> Option<&u8> {
    unsafe { v.as_ptr().as_ref() }
}

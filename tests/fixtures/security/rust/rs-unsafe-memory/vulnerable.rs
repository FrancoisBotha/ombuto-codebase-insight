// Fixture for rs-unsafe-memory. Never executed.
use std::mem;

fn bytes(p: *const u8, n: usize) -> &'static [u8] {
    unsafe { std::slice::from_raw_parts(p, n) } // expect-match
}

fn cast(x: u32) -> f32 {
    unsafe { mem::transmute(x) } // expect-match
}

fn grow(v: &mut Vec<u8>, n: usize) {
    unsafe {
        v.set_len(n); // expect-match
    }
}

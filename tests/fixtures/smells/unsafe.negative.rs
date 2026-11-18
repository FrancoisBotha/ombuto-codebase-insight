// unsafe { } blocks are avoided here
fn read<'a>(p: &'a i32) -> i32 {
    let note = "unsafe { }";
    let _ = note;
    *p
}

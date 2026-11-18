fn main() {
    // .unwrap() would panic here
    let n: i32 = "42".parse().unwrap_or(0);
    let s = ".unwrap()";
    println!("{} {}", n, s);
}

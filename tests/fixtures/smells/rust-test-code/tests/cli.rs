use std::process::Command;

#[test]
fn runs() {
    let out = Command::new("herdr").output().unwrap();
    assert!(String::from_utf8(out.stdout).unwrap().is_empty());
}

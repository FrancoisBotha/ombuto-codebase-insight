// Fixture for rs-command-shell. Never executed.
use std::process::Command;

fn run(cmd: &str) {
    Command::new("sh").arg("-c").arg(cmd).output().unwrap(); // expect-match
}

fn ping(host: String) {
    std::process::Command::new("bash") // expect-match
        .args(["-c", &format!("ping -c 1 {host}")])
        .status()
        .unwrap();
}

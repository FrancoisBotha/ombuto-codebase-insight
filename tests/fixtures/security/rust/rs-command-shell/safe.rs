// Safe counterpart for rs-command-shell: no shell, or a constant shell line.
use std::process::Command;

fn run(host: &str) {
    Command::new("ping").arg("-c").arg("1").arg(host).output().unwrap();
    Command::new("sh").arg("-c").arg("uptime").output().unwrap();
    Command::new("sh").args(["-c", "ls -la"]).status().unwrap();
}

//! Fixture crate.
use std::io;

/// A point.
pub struct Point {
    pub x: i32,
    y: i32,
}

pub enum Mode {
    A,
    B(i32),
}

pub trait Shape {
    fn area(&self) -> f64;
    fn describe(&self) -> String {
        if self.area() > 1.0 { "big".into() } else { "small".into() }
    }
}

type Id = u32;

pub const MAX: u32 = 10;
static COUNT: u32 = 0;

pub mod inner {
    pub fn hidden() {}
}

/// Adds n and m.
pub fn add(n: i32, m: i32) -> i32 {
    if n > 0 && m > 0 || n < -5 {
        for i in 0..n {
            let _ = i;
        }
        1
    } else if n == 0 {
        0
    } else {
        -1
    }
}

impl Point {
    pub fn new(x: i32) -> Self {
        Point { x, y: 0 }
    }

    fn kind(&self, n: Option<i32>) -> &str {
        match n {
            Some(1) | Some(2) => "few",
            Some(v) if v > 10 => "many",
            None => "none",
            _ => "some",
        }
    }
}

impl Shape for Point {
    fn area(&self) -> f64 {
        (self.x * self.y) as f64
    }
}

fn read(path: &str) -> Result<String, io::Error> {
    let s = std::fs::read_to_string(path)?;
    let mut i = 0;
    'outer: loop {
        while i < 3 {
            i += 1;
            if i == 2 {
                break 'outer;
            }
        }
        let f = |a: i32| if a > 0 { a } else { 0 };
        let _ = f(1);
        let _ = read(path);
    }
    Ok(s)
}

#[cfg(not(test))]
mod runtime {
    pub fn port() -> u16 {
        std::env::var("PORT").unwrap().parse().unwrap()
    }
}

pub fn start() {}

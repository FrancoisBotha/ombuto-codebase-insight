pub fn parse_port(s: &str) -> u16 {
    s.parse().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        assert_eq!(parse_port("80"), 80);
        let v: u16 = "8080".parse().unwrap();
        assert_eq!(v, 8080);
        let n: Option<u8> = Some(1);
        n.unwrap();
    }
}

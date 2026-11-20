use crate::models::Item;

pub struct Service {
    repo: Repo,
}

impl Service {
    pub fn new(repo: Repo) -> Self {
        Self { repo }
    }

    pub async fn load(&self, id: &str) -> Item {
        let item = self.repo.find(id).await;
        self.validate(&item);
        helper(&item);
        let key = Item::key_for(id);
        let cfg = crate::config::load();
        let v: Vec<i32> = Vec::<i32>::new();
        println!("{}", key);
        Item { id: key }
    }

    fn validate(&self, item: &Item) {
        Self::check(item);
    }

    fn check(item: &Item) {}
}

fn factorial(n: u64) -> u64 {
    if n <= 1 { 1 } else { n * factorial(n - 1) }
}

fn each(items: &[Item]) {
    items.iter().for_each(|i| process(i));
    let p = models::Point { x: 1 };
}

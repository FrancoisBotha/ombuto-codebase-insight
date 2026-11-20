package app;

import java.util.Objects;

public class Service {
    private final Repo repo;
    private final Cache cache = new Cache();

    public Service(Repo repo) {
        super();
        this.repo = repo;
    }

    public Item load(String id) {
        Item item = this.repo.find(id);
        repo.save(item);
        validate(item);
        int h = Objects.hash(id);
        String s = java.util.Objects.toString(item);
        Object m = new app.model.Model<String>();
        return new Item(item);
    }

    void validate(Item item) {
        System.out.println(item);
    }

    static int factorial(int n) {
        return n <= 1 ? 1 : n * factorial(n - 1);
    }

    void each(java.util.List<Item> items) {
        items.forEach(i -> process(i));
        Runnable r = new Runnable() {
            public void run() {
                compute();
            }
        };
    }
}

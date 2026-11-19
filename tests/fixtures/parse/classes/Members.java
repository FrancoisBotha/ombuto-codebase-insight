package app.model;

import java.util.List;
import java.util.Map;

public class Car extends Vehicle implements Comparable<Car>, app.io.Serializable {
    public String name;
    private Engine engine;
    protected List<Wheel> wheels;
    int count, total;
    private static final Map<String, Tag> TAGS = null;

    public Car(Engine engine) {
        this.engine = engine;
    }

    private Status start() {
        return null;
    }

    public void stop() {
    }

    protected <T> Optional<T> find(String key) {
        return null;
    }
}

interface Drivable extends Movable, app.Steerable {
    int MAX = 1;
}

enum Color implements Paintable {
    RED;
    private Shade shade;
}

record Point(int x, int y) implements Shape {
}

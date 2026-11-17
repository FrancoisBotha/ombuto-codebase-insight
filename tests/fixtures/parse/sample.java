package demo;

import java.util.List;

/** A counter. */
public class Counter implements Shape {
    private int count = 0;

    /** Adds n. */
    public int add(int n, int m) {
        if (n > 0 && m > 0 || n < -5) {
            for (int i = 0; i < n; i++) {
                count += i;
            }
        } else if (n == 0) {
            count = 0;
        } else {
            count--;
        }
        return count;
    }

    static String kind(int n) {
        return switch (n) {
            case 1 -> "one";
            case 2, 3 -> "few";
            default -> n > 10 ? "many" : "some";
        };
    }

    void loop(int[] xs) {
        outer:
        for (int x : xs) {
            while (x > 0) {
                x--;
                if (x == 2) break outer;
            }
        }
        try {
            loop(xs);
        } catch (IllegalStateException | RuntimeException e) {
            count = -1;
        }
    }

    Counter() {}

    public double area() { return 0; }
}

interface Shape {
    double area();
}

enum Mode { A, B }

record Point(int x, int y) {}

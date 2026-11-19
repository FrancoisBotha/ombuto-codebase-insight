package shop.catalog;

import java.util.Comparator;
import java.util.List;
import java.util.Locale;

public class ProductMatcher {

    public static String normalizeSku(String raw) {
        String s = raw.trim().toUpperCase(Locale.ROOT);
        s = s.replaceAll("[^A-Z0-9]", "");
        if (s.startsWith("SKU")) {
            s = s.substring(3);
        }
        return s;
    }

    public static int editDistance(String a, String b) {
        int[] prev = new int[b.length() + 1];
        int[] cur = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) {
            prev[j] = j;
        }
        for (int i = 1; i <= a.length(); i++) {
            cur[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                cur[j] = Math.min(Math.min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost);
            }
            int[] t = prev;
            prev = cur;
            cur = t;
        }
        return prev[b.length()];
    }

    public static void rankByPopularity(List<Product> products) {
        products.sort(Comparator.comparingLong((Product p) -> p.unitsSoldLast30Days).reversed()
                .thenComparing(p -> p.title));
    }
}

/* sample.c: golden fixture for the C extraction spec (CCPP-002). */
#include <stdlib.h>
#include "sample.h"

#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define LIMIT 10

/** A point. */
struct point {
  int x;
  int y;
};

union value {
  int i;
  double d;
};

enum color { RED, GREEN, BLUE };

typedef struct point point_t;
typedef int (*compare_fn)(const void *, const void *);

int counter = 0;
static int hidden_total;
extern int declared_elsewhere;
int (*on_event)(int code);

int area(int w, int h);

/*! Adds two numbers. */
int add(int a, int b) {
  return a + b;
}

/// Clamps a value.
/// A run of Doxygen lines.
static int clamp(int v, int lo, int hi) {
  if (v < lo) {
    return lo;
  } else if (v > hi) {
    return hi;
  } else {
    return v;
  }
}

//! Scores a run.
int classify(int n, int flags) {
  int score = 0;
  for (int i = 0; i < n; i++) {
    while (flags && score < LIMIT) {
      score += i ? 1 : 2;
      flags--;
    }
  }
  switch (n) {
    case 0:
      goto done;
    default:
      break;
  }
  do {
    score--;
  } while (score > 0 || n < 0 || flags);
#ifdef DEBUG
  score++;
#endif
done:
  return score;
}

int area(int w, int h) { return w * h; }

// A plain comment is not documentation.
int fact(int n) { return n <= 1 ? 1 : n * fact(n - 1); }

static int variadic(const char *fmt, ...) { return fmt != 0; }

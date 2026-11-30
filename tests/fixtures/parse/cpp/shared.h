/* shared.h: a header parsed both as C and as C++ (CCPP-003, epic 53 D1). */
#ifndef SHARED_H
#define SHARED_H

#define SQUARE(x) ((x) * (x))

/** A 2D vector. */
struct vec2 {
  int x;
  int y;
};

typedef struct vec2 vec2_t;

/** Length squared. */
int vec2_len2(struct vec2 v);

static inline int vec2_dot(struct vec2 a, struct vec2 b) {
  return a.x * b.x + a.y * b.y;
}

extern int vec2_count;
int vec2_default_scale = 1;

#endif

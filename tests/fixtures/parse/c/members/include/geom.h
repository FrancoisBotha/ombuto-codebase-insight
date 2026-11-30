/* geom.h: struct composition fixture for C (CCPP-006). */
#ifndef GEOM_H
#define GEOM_H

#include <stddef.h>

/** A point. */
struct point {
  int x;
  int y;
};

typedef struct point point_t;

union value {
  int i;
  double d;
  struct point at;
};

#endif

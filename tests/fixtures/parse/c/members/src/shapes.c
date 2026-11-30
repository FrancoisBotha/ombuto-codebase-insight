/* shapes.c: struct composition fixture for C (CCPP-006). */
#include "geom.h"

struct rect {
  struct point origin;
  point_t size;
  union value tag;
  struct rect *next;
  size_t count;
  union {
    int flags;
    unsigned mask;
  };
};

int rect_area(const struct rect *r) { return r->size.x * r->size.y; }

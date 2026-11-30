#include <string.h>
void f(char *d, const char *s, Obj o, Obj *p) {
  strncpy(d, s, 4);
  snprintf(d, 4, "%s", s);
  o.gets();
  p->strcpy(d);
  my_sprintf(d);
  safe::strcat(d, s);
  strcpy_s(d, 4, s);
  /* strcpy(d, s) */
  const char *t = "gets(buf)";
}

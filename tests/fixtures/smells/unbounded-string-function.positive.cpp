#include <string.h>
void f(char *d, const char *s, char *buf) {
  strcpy(d, s);
  std::strcat(d, s);
  sprintf(buf, "%s", s);
  gets(buf);
  vsprintf(buf, "%d", ap);
}

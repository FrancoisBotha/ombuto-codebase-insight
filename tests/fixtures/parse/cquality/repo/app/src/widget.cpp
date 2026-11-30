#include "widget.h"

namespace {
int used_anon() { return 7; }
int unused_anon() { return 8; }
}  // namespace

int Widget::run() { return helper() + used_anon(); }
int Widget::helper() { return 1; }
int Widget::unused() { return 2; }
void Widget::hook() {}

int Pal::open() { return 0; }
int Pal::secret() { return 3; }

class Local {
 public:
  Local() {}
  int go() { return used_inline(); }

 private:
  int used_inline() { return 1; }
  int dead_inline() { return 0; }
};

// Exported with no caller: never reported.
int exported_tool() { return Local().go(); }

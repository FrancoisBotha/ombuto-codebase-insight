// Widget (CCPP-007 dead-code fixture): private members declared here,
// defined out of line in widget.cpp.
#pragma once

class Widget {
 public:
  int run();

 private:
  int helper();
  int unused();
  virtual void hook();
};

class Pal {
  friend class Buddy;

 public:
  int open();

 private:
  int secret();
};

// Golden fixture for the C/C++ smell lexer (CCPP-007, NFR-083): comments,
// prefixed strings and characters, raw strings and line continuations.
#include <cstdio>
#include "widget.h"

// TODO: split this file \
   goto continued_comment_is_still_a_comment
/* FIXME block comment
   strcpy(dst, src) inside a comment */

namespace demo {

const char *plain = "goto in a string // not a comment";
const wchar_t *wide = L"strcpy(wide)";
const char *utf8 = u8"sprintf(utf8)";
const char16_t *u16 = u"gets(u16)";
const char32_t *u32 = U"strcat(u32)";
const char quote = '"';
const char apostrophe = '\'';
const wchar_t wch = L'x';
const char16_t c16 = u'y';
const char32_t c32 = U'z';
const int million = 1'000'000;
const unsigned mask = 0xFF'FF;

const char *raw = R"sql(
  SELECT "goto" FROM t; -- strcpy(a, b) /* not a comment */
  // TODO not a comment either
)sql";
const char *raw_tricky = R"x(a )" still inside )x";
const wchar_t *wide_raw = LR"(gets(w))";
const char *utf8_raw = u8R"d(sprintf(d))d";

const char *continued = "first half \
goto second half";

#define LOG(msg) \
  std::puts(msg)

int after() { return million; } // HACK keep this
}  // namespace demo

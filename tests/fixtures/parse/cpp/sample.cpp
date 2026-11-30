// sample.cpp: golden fixture for the C++ extraction spec (CCPP-003).
#include <string>

namespace net::http {

/** An HTTP client. */
class Client {
  int fd_ = 0;

 public:
  Client(int fd) : fd_(fd) {}
  ~Client() {}
  /// Sends a buffer.
  void send(const char *buf);
  void send(const std::string &s);
  bool operator==(const Client &o) const { return fd_ == o.fd_; }
  using Handle = int;

 protected:
  int retries() const { return 3; }

 private:
  void reset() { fd_ = 0; }
};

struct Options {
  int timeout() const { return 30; }

 private:
  int secret() const { return 1; }
};

}  // namespace net::http

namespace net {
namespace http {

void Client::send(const char *buf) {
  for (const char *p = buf; *p; ++p) {
    if (*p == '\n') {
      return;
    }
  }
}

void Client::send(const std::string &s) {
  for (char c : s) {
    if (c == '\0') break;
  }
  try {
    send(s.c_str());
  } catch (const std::exception &e) {
    if (fd_ < 0) {
      reset();
    }
  } catch (...) {
  }
}

}  // namespace http
}  // namespace net

namespace {
int helper(int x) { return x * 2; }
const char *kJson = R"json({"a": "}", "b": [1, 2]})json";
}  // namespace

template <typename T, int N = 4>
T scaled(T value) {
  auto twice = [](T v) { return v + v; };
  int total = 0;
  for (int i = 0; i < N; i++) {
    total += [&](int k) { return k > 0 ? k : -k; }(i);
  }
  return twice(value) + total;
}

template <class T = int>
class Box {
 public:
  T get() const { return value_; }

 private:
  T value_{};
};

using Count = unsigned long;

auto square = [](int x) { if (x < 0) { return -x * x; } return x * x; };

net::http::Client operator+(const net::http::Client &a, const net::http::Client &b) {
  return a;
}

static int internal_only() { return 0; }

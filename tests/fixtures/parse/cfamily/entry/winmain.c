#include <windows.h>

int main(void);

#ifdef _WIN32
int WINAPI WinMain(HINSTANCE inst, HINSTANCE prev, LPSTR cmd, int show) { return run(); }
int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, LPWSTR cmd, int show) { return run(); }
int wmain(int argc, wchar_t **argv) { return run(); }
#else
int main(void) { return run(); }
#endif

int run(void) { return 0; }

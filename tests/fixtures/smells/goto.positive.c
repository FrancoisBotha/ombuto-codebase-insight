int f(int x) {
  if (x) goto done;
  x++;
done:
  return x;
}

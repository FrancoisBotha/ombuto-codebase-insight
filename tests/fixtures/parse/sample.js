// Plain comment, not a doc comment.
function fib(n) {
  if (n < 2) return n;
  return fib(n - 1) + fib(n - 2);
}

/** Finds the first match. */
export const find = (items, pred) => {
  outer: for (const item of items) {
    switch (item.kind) {
      case 'a':
      case 'b':
        if (pred(item)) break outer;
        break;
      default:
        continue;
    }
  }
  return null;
};

const handlers = {
  onOpen() {
    try {
      return 1;
    } catch (err) {
      return err ?? null;
    }
  },
  onClose: function () {},
};

export default handlers;

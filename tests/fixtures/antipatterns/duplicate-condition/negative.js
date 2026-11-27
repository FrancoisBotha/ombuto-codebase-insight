// logic/duplicate-condition: negative. No chain repeats a condition.

export function distinct(a, b, c) {
  if (a) return 1;
  else if (b) return 2;
  else if (c) return 3;
  return 0;
}

export function differentOperators(x) {
  if (x === 1) return 'strict';
  else if (x == 1) return 'loose';
  return 'none';
}

export function differentLiterals(status) {
  if (status === 'open') return 1;
  else if (status === 'closed') return 2;
  return 0;
}

export function separateStatements(a) {
  if (a) console.log('first');
  if (a) console.log('second'); // two statements, not one chain
}

export function nestedNotChained(a) {
  if (a) {
    if (a) return 1; // nested inside the branch, not a later condition
  }
  return 0;
}

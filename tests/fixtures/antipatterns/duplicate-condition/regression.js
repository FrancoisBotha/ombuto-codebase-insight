// logic/duplicate-condition: regression. Near-misses found while building
// the rule; none may fire.

export function switchCases(x) {
  switch (x) {
    case 1: return 'a';
    case 1: return 'b'; // a switch, not an if / else-if chain
    default: return 'c';
  }
}

export function elseBlockWithIf(a) {
  if (a) {
    return 1;
  } else {
    if (a) return 2; // inside an else block, not an else-if
  }
  return 0;
}

export function templateLiterals(x, y) {
  if (`${x}` === 'a') return 1;
  else if (`${y}` === 'a') return 2;
  return 0;
}

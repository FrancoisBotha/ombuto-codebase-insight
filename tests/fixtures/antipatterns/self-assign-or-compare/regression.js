// logic/self-assign-or-compare, regression: idioms that must stay silent.
export function spin(step) {
  while (1 === 1) { // a deliberate constant condition
    if (step()) break;
  }
  return "a" == "a";
}

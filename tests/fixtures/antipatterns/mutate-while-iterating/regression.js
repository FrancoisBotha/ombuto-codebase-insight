// collections/mutate-while-iterating: regression. Near-misses found while
// building the rule; none may fire.

export function mutatorInIterable(items) {
  for (const x of items.splice(0, 2)) console.log(x); // the mutation is the iterable, not in the body
}

export function loopVariableNamedLikeCollection(groups) {
  for (const items of groups) items.push(1); // receiver is the loop variable
}

export function sameNameDifferentReceiver(list, other) {
  list.forEach((x) => other.list.push(x)); // `list` only as a property of another receiver
}

export function bareCall(items) {
  for (const x of items) push(x); // no receiver
}

export function selfReceiver() {
  for (const x of this) this.push(x); // `this` is not a plain identifier
}

function push() {}

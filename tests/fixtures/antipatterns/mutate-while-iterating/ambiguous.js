// collections/mutate-while-iterating: ambiguous. The rule cannot be sure the
// loop and the mutation share a collection, so it stays silent.

export class Bag {
  prune() {
    for (const x of this.items) this.items.splice(0, 1); // member chain, not a plain identifier
  }
}

export function alias(items) {
  const view = items;
  for (const x of view) items.push(x); // aliasing is not followed
}

export function fromCall(items) {
  for (const x of getItems()) items.push(x); // iterable is a call result
}

export function property(state) {
  for (const x of state.list) state.list.pop(); // property path
}

export function indexed(groups, i) {
  for (const x of groups[i]) groups[i].push(x); // subscript receiver
}

function getItems() {
  return [];
}

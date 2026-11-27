// collections/mutate-while-iterating: negative. Correct code: nothing fires.

export function collect(tasks, done) {
  for (const t of tasks) done.push(t); // another collection
}

export function drain(queue) {
  while (queue.length) queue.shift(); // a while loop drains on purpose
}

export function removeBackwards(list) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i]) list.splice(i, 1); // index loop, no iterable
  }
}

export function lookups(xs) {
  for (const x of xs) xs.includes(x); // not a mutator
}

export function padRows(rows) {
  for (const row of rows) row.push(0); // mutates the element, not the collection
}

export function copies(tasks) {
  for (const t of [...tasks]) tasks.splice(tasks.indexOf(t), 1);
  for (const t of tasks.slice()) tasks.splice(tasks.indexOf(t), 1);
  for (const t of Array.from(tasks)) tasks.splice(tasks.indexOf(t), 1);
  tasks.slice().forEach((t) => tasks.splice(tasks.indexOf(t), 1));
}

export function afterTheLoop(xs) {
  for (const x of xs) console.log(x);
  xs.push(1);
}

export function setDelete(seen) {
  for (const k of seen) seen.delete(k); // Set and Map deletion while iterating is well defined
}

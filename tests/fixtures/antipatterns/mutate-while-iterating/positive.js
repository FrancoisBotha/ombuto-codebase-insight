// collections/mutate-while-iterating: positive. Each line marked "finding"
// mutates the collection its loop is iterating.

export function dropDone(tasks) {
  for (const t of tasks) {
    if (t.done) tasks.splice(tasks.indexOf(t), 1); // finding: later items are skipped
  }
}

export function grow(queue) {
  for (const item of queue) {
    queue.push(item.child); // finding: the loop also visits what it adds
  }
}

export function viaForEach(list) {
  list.forEach((x) => {
    if (!x) list.splice(list.indexOf(x), 1); // finding
  });
}

export function nested(rows, cols) {
  for (const r of rows) {
    for (const c of cols) {
      if (r === c) rows.shift(); // finding: the outer loop iterates rows
    }
  }
}

export function viaMap(items) {
  return items.map((x) => (x ? x : items.pop())); // finding
}

export function byKey(names) {
  for (const i in names) {
    if (!names[i]) names.splice(Number(i), 1); // finding
  }
}

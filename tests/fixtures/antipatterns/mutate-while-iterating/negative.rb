# collections/mutate-while-iterating: negative. Correct code: nothing fires.

def collect(tasks, done)
  tasks.each { |t| done.push(t) } # another collection
end

def drain(queue)
  while queue.any?
    queue.shift # a while loop drains on purpose
  end
end

def lookups(xs)
  xs.each { |x| xs.include?(x) } # not a mutator
end

def pad_rows(rows)
  rows.each { |row| row.push(0) } # mutates the element
end

def copies(tasks)
  tasks.dup.each { |t| tasks.delete(t) }
  tasks.to_a.each { |t| tasks.delete(t) }
  tasks.clone.each { |t| tasks.delete(t) }
end

def in_place(tasks)
  tasks.reject! { |t| t.done? } # the idiomatic way
end

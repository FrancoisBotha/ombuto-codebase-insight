# collections/mutate-while-iterating: positive. Each line marked "finding"
# mutates the collection its loop is iterating.

def drop_done(tasks)
  tasks.each do |t|
    tasks.delete(t) if t.done? # finding: the next item is skipped
  end
end

def grow(queue)
  queue.each { |item| queue.push(item.child) } # finding
end

def by_for(list)
  for x in list
    list.delete_at(0) if x.nil? # finding
  end
end

def mapped(xs)
  xs.map { |x| xs.shift } # finding
end

def indexed(rows)
  rows.each_with_index do |r, i|
    rows.insert(i, r) # finding
  end
end

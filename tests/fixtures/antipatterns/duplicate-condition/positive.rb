# logic/duplicate-condition: positive. Each chain repeats a condition that
# calls nothing, so the later branch can never run.

def same_name(a, b)
  if a
    1
  elsif b
    2
  elsif a
    3
  end
end

def comparison(status)
  if status == :open
    1
  elsif status == :closed
    2
  elsif status == :open
    3
  end
end

def pure_readers(items)
  if items.empty?
    "none"
  elsif items.size > 1
    "many"
  elsif items.empty?
    "again"
  end
end

def instance_vars
  if @ready && @count > 0
    1
  elsif (@ready && @count > 0)
    2
  end
end

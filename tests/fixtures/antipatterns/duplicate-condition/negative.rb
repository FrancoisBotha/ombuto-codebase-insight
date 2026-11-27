# logic/duplicate-condition: negative. No chain repeats a condition.

def distinct(a, b, c)
  if a
    1
  elsif b
    2
  elsif c
    3
  end
end

def separate(a)
  puts "first" if a
  puts "second" if a
end

def unless_and_if(a)
  return 1 unless a
  return 2 if a
end

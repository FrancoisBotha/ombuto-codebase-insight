def a
  risky
rescue
end

def b
  risky
rescue => e
  nil
end

def c
  begin; risky; rescue; end
end

value = risky rescue nil

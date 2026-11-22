def a
  risky
rescue
  log_error
end

def b
  risky
rescue => e
  # deliberately ignored: a cache miss is fine
end

def c
  risky
rescue Timeout::Error
  nil
end

def d
  risky
rescue
  nil_count += 1
end
x = risky rescue default_value
s = "rescue
  nil"

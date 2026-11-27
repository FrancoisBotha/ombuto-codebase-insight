# logic/duplicate-condition: ambiguous. A method call in the chain may change
# the answer, so the rule stays silent.

def calls(queue)
  if queue.pop
    1
  elsif queue.pop
    2
  end
end

def bare_method_name
  if ready
    1
  elsif ready
    2
  end
end

def call_elsewhere(state)
  if state.ready?
    1
  elsif refresh!(state)
    2
  elsif state.ready?
    3
  end
end

def ready
  true
end

def refresh!(_state)
  false
end

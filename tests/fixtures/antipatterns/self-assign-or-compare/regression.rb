# logic/self-assign-or-compare, regression: idioms that must stay silent.
def spin(step)
  loop do
    break if step.call
  end
  1 == 1 # a deliberate constant condition
end

def cached(value)
  value ||= value # an operator assignment, not a plain one
  value
end

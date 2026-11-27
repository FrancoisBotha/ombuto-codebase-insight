# logic/duplicate-condition: regression. Near-misses found while building
# the rule; none may fire.

def case_when(x)
  case x
  when 1 then "a"
  when 1 then "b"
  end
end

def else_block_with_if(a)
  if a
    1
  else
    if a
      2
    end
  end
end

def interpolation(x, y)
  if "#{x}" == "a"
    1
  elsif "#{y}" == "a"
    2
  end
end

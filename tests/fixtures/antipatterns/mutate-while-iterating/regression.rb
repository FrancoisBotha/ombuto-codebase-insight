# collections/mutate-while-iterating: regression. Near-misses found while
# building the rule; none may fire.

def mutator_in_iterable(items)
  items.shift(2).each { |x| puts x } # the mutation is the iterable, not in the block
end

def block_variable_named_like_collection(groups)
  groups.each { |items| items.push(1) } # receiver is the block variable
end

def same_name_different_receiver(list, other)
  list.each { |x| other.list.push(x) }
end

def self_receiver
  each { |x| self.push(x) } # `self` is not a plain identifier
end

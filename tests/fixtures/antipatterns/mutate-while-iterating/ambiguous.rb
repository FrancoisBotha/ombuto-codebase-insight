# collections/mutate-while-iterating: ambiguous. The rule cannot be sure the
# loop and the mutation share a collection, so it stays silent.

class Bag
  def prune
    @items.each { |x| @items.delete(x) } # instance variable, not a plain identifier
  end
end

def alias_of(items)
  view = items
  view.each { |x| items.push(x) } # aliasing is not followed
end

def from_call(items)
  load_items.each { |x| items.push(x) } # iterable is a call result
end

def shovel(items)
  items.each { |x| items << x } # `<<` is an operator, not a Call record: not modelled yet
end

# logic/self-assign-or-compare, positive: every line marked "finding" is one.
def resize(box, width, height)
  width = width # finding: the parameter is assigned to itself
  return nil if height < height # finding: never true
  [box, width, height]
end

class Point
  def initialize(x, y)
    @x = @x # finding: meant @x = x
    @y = y
  end

  def equals(other)
    @x == @x && @y == other.y # finding: meant other.x
  end
end

def pick(items, i, j)
  items[i] = items[i] # finding: meant items[j]
  j
end

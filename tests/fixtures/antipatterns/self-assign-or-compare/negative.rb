# logic/self-assign-or-compare, negative: no finding.
def missing?(x)
  x != x # the NaN idiom
end

def scale(width, height)
  width = height
  width += width
  width * width == height
end

class Box
  attr_writer :label

  def size=(value)
    @size = @size # inside a setter
    notify(value)
  end

  def refresh
    self.label = self.label # attr_writer: re-runs the writer
  end
end

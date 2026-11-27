# logic/self-assign-or-compare, negative: no finding.
def is_missing(x):
    return x != x  # the NaN idiom


def scale(width, height):
    width = height
    width += width
    return width * width == height


class Box:
    @property
    def size(self):
        return self._size

    @size.setter
    def size(self, value):
        self._size = self._size  # inside a setter
        self.notify(value)

    def refresh(self):
        self.size = self.size  # re-runs the @property setter on purpose

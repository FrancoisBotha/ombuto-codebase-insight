# logic/self-assign-or-compare, positive: every line marked "finding" is one.
def resize(box, width, height):
    width = width  # finding: the parameter is assigned to itself
    if box.height < box.height:  # finding: never true
        return None
    return width, height


class Point:
    def __init__(self, x, y):
        self.x = self.x  # finding: meant self.x = x
        self.y = y

    def equals(self, other):
        return self.x == self.x and self.y == other.y  # finding: meant other.x


def pick(items, i, j):
    items[i] = items[i]  # finding: meant items[j]
    return j is j  # finding

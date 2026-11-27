# logic/self-assign-or-compare, ambiguous: no finding (uncertainty means silence).
def sync(obj, nxt):
    obj.value = obj.value  # obj may have a property setter
    return nxt() == nxt()  # calls: the two sides may differ


class Child(Base):
    def __init__(self):
        self.mode = self.mode  # the property may be inherited


class Watched:
    def __setattr__(self, name, value):
        object.__setattr__(self, name, value)

    def touch(self):
        self.mode = self.mode  # __setattr__ runs on every assignment

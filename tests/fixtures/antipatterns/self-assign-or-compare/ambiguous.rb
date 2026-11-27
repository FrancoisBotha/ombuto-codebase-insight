# logic/self-assign-or-compare, ambiguous: no finding (uncertainty means silence).
def sync(obj)
  obj.value = obj.value # a writer method call
  self.mode = self.mode # a writer method call
  fetch == fetch # method calls: the two sides may differ
end

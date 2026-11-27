# logic/self-assign-or-compare, regression: idioms that must stay silent.
limit = 10


class Config:
    limit = limit  # copies the module name into the class namespace


def spin(step):
    while 1 == 1:  # a deliberate constant condition
        if step():
            break
    return True == True

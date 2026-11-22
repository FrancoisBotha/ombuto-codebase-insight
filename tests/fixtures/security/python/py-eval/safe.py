# Safe counterpart for py-eval.
import ast


def calc(text, model):
    two = eval("1 + 1")
    model.eval()
    return ast.literal_eval(text), two

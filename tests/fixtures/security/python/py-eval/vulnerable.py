# Fixture for py-eval. Never executed.


def calc(expr):
    return eval(expr)  # expect-match


def run(code_text):
    exec(f"result = {code_text}")  # expect-match

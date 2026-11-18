def load(path):
    try:
        return open(path).read()
    except OSError:
        # never use a bare except: here
        return "except:"

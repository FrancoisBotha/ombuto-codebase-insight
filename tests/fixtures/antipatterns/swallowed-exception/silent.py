# Nothing in this file may be reported.
try:
    import ujson as json
except ImportError:
    pass


def commented():
    try:
        risky()
    except ValueError:
        # malformed rows are skipped on purpose
        pass


def cleanup(f):
    try:
        f.close()
    except OSError:
        pass


def missing(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def handled():
    try:
        risky()
    except Exception as e:
        log.warning("failed: %s", e)


def fallback(text):
    try:
        return int(text)
    except ValueError:
        return None


def try_parse_cascade(text):
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    return None

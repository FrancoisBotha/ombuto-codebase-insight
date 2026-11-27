# error-handling/swallowed-exception: regression, so no finding.
# The deliberate idioms the XLAP-001 spike labelled: best-effort cleanup of
# several things, and parsing that has no effect outside the function.
import os
import shutil
from datetime import datetime


def remove_temp(path, directory):
    try:
        os.unlink(path)
        shutil.rmtree(directory)
    except Exception:
        pass


def parse_date(text):
    value = None
    try:
        value = datetime.strptime(text, "%Y-%m-%d")
    except Exception:
        pass
    return value

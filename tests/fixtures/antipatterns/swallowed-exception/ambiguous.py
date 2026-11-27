# error-handling/swallowed-exception: ambiguous, so no finding.
# The callee can't be resolved (a global, self, a parameter), so the rule
# can't tell whether the protected code has a side effect. Uncertainty means silence.
def save(record):
    try:
        db.insert(record)
    except Exception:
        pass


class Repo:
    def persist(self, row):
        try:
            self.store.put(row)
        except:
            pass


def via_parameter(client, msg):
    try:
        client.send(msg)
    except BaseException:
        pass

# performance/query-in-loop, regression (XLAP-011): false positives found
# while building the rule. None of these may give a finding.
from app.models import Book


def regressions(request):
    # The query is the comprehension's collection, not its element: it runs once.
    ids = [b.id for b in Book.objects.filter(live=True)]
    # The query is the for loop's collection.
    for b in Book.objects.filter(live=False).only("id"):
        b.touch()
    # A range over a collection's length is still a range.
    for i in range(len(ids)):
        Book.objects.filter(pk=ids[i]).exists()
    # The batch filter is on a later call of the same chain.
    for chunk in chunks(ids):
        Book.objects.exclude(draft=True).filter(id__in=chunk).delete()
    return ids

# performance/query-in-loop, ambiguous (XLAP-011): each loop probably runs
# a query per item, but the rule can't prove it, so it reports nothing.
from app.models import Book


class BookService:
    def __init__(self, session):
        self.session = session

    def titles(self, ids, session):
        # The session is an attribute or a parameter: not resolved.
        for i in ids:
            self.session.query(Book).get(i)
        for i in ids:
            session.query(Book).get(i)
        # A model class handed in at run time.
        model = pick_model(ids)
        for i in ids:
            model.objects.get(pk=i)
        # The name is rebound in the function: not the imported model.
        Book = load_book_class()
        for i in ids:
            Book.objects.get(pk=i)

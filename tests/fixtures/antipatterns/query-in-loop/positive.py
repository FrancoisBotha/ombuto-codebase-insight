# performance/query-in-loop, positive (XLAP-011): Django, SQLAlchemy and
# Flask-SQLAlchemy. Every line marked FIRES gives exactly one finding.
from app.models import Author, Book
from app.db import db


def author_books(request):
    authors = load_authors(request)
    counts = []
    for author in authors:
        counts.append(Book.objects.filter(author_id=author.id).count())  # FIRES
    names = [Author.objects.get(pk=b.author_id).name for b in counts]  # FIRES
    for b in counts:
        db.session.query(Book).get(b)  # FIRES
    while_ids = [Book.query.filter_by(id=i).first() for i in request.ids]  # FIRES
    return counts, names, while_ids

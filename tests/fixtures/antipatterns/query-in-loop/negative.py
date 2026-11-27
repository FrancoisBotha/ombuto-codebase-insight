# performance/query-in-loop, negative (XLAP-011): resolved ORM queries that
# must stay silent. Literal and range loops, while loops, and loops that
# already batch (__in, in_, select_related, prefetch_related, IN lists).
from app.models import Author, Book
from app.db import db


def view(request):
    first = Book.objects.get(pk=request.id)
    for i in range(10):
        Book.objects.get(pk=i)
    for status in ["draft", "live"]:
        Book.objects.filter(status=status).count()
    while request.more:
        Book.objects.first()
    for chunk in chunks(request.ids):
        Book.objects.filter(id__in=chunk).update(read=True)
    for chunk in chunks(request.ids):
        db.session.query(Book).filter(Book.id.in_(chunk)).all()
    for author in Author.objects.prefetch_related("books"):
        Book.objects.filter(author=author).exists()
    for author in Author.objects.select_related("publisher"):
        Book.objects.filter(publisher=author.publisher).exists()
    for chunk in chunks(request.ids):
        db.session.execute("SELECT * FROM book WHERE id IN (:ids)", {"ids": chunk})
    return first

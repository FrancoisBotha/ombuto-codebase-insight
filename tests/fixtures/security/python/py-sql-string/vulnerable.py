# Fixture for py-sql-string. Never executed.
from flask import Flask, request

app = Flask(__name__)


@app.route("/user")
def user(db):
    uid = request.args.get("id")
    cur = db.cursor()
    cur.execute(f"SELECT * FROM users WHERE id = {uid}")  # expect-match
    return cur.fetchall()


def by_name(cur, name):
    cur.execute("SELECT * FROM users WHERE name = '%s'" % name)  # expect-match
    cur.execute("DELETE FROM t WHERE id = {}".format(name))  # expect-match

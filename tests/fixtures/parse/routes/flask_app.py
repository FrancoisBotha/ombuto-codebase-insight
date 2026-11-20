from flask import Blueprint, Flask

app = Flask(__name__)
bp = Blueprint("users", __name__, url_prefix="/users")
items = Blueprint("items", __name__)
admin = Blueprint("admin", __name__, url_prefix="/old")


@app.route("/")
def index():
    return "home"


@app.route("/login", methods=["GET", "POST"])
def login():
    return "login"


@bp.route("/<int:user_id>")
def get_user(user_id):
    return "user"


@bp.route("/", methods=["POST"])
def create_user():
    return "created"


@bp.get("/me")
def me():
    return "me"


@items.delete("/<item_id>")
def delete_item(item_id):
    return ""


@admin.route("/stats", methods=("GET",))
def stats():
    return ""


def helper():
    return 1


app.register_blueprint(bp)
app.register_blueprint(items, url_prefix="/items")
app.register_blueprint(admin, url_prefix="/admin")

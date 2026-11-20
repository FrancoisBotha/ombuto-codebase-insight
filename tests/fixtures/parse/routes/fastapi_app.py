from fastapi import APIRouter, FastAPI

app = FastAPI()
router = APIRouter(prefix="/users", tags=["users"])
admin = APIRouter()


@app.get("/health")
def health():
    return {"ok": True}


@router.get("/")
async def list_users():
    return []


@router.get("/{user_id}")
async def get_user(user_id: int):
    return {}


@router.post("", status_code=201)
async def create_user():
    return {}


@router.api_route("/sync", methods=["PUT", "PATCH"])
def sync_users():
    return {}


@admin.delete("/cache")
def clear_cache():
    return None


def helper():
    return 1


app.include_router(router, prefix="/api")
app.include_router(admin, prefix="/admin")

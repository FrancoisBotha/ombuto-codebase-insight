use axum::{
    routing::{delete, get, post},
    Router,
};

async fn root() -> &'static str {
    "hello"
}

async fn list_users() -> &'static str {
    "users"
}

async fn create_user() -> &'static str {
    "created"
}

async fn get_user() -> &'static str {
    "user"
}

pub struct Handlers;

impl Handlers {
    pub async fn remove(&self) {}
}

fn user_routes() -> Router {
    Router::new()
        .route("/", get(list_users).post(create_user))
        .route("/:id", get(get_user).delete(delete_user))
}

async fn delete_user() {}

pub fn app() -> Router {
    let api = Router::new()
        .route("/health", get(|| async { "ok" }))
        .nest("/users", user_routes());

    Router::new()
        .route("/", get(root))
        .route("/items", axum::routing::post(create_user))
        .nest("/api", api)
}

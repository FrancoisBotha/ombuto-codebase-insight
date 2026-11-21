from django.http import HttpResponse
from django.urls import include, path, re_path
from django.views import View

from . import views
from .views import ArticleDetail


def index(request):
    return HttpResponse("home")


class ItemView(View):
    def get(self, request):
        return HttpResponse("list")

    def post(self, request):
        return HttpResponse("create")

    def helper(self):
        return None


api_patterns = [
    path("items/", ItemView.as_view(), name="items"),
    path("items/<int:pk>/", views.item_detail),
]

urlpatterns = [
    path("", index, name="index"),
    re_path(r"^archive/(?P<year>[0-9]{4})/$", views.archive),
    path("articles/<slug:slug>/", ArticleDetail.as_view()),
    path("api/v1/", include(api_patterns)),
    path("blog/", include("blog.urls")),
    path("inline/", include([
        path("one/", index),
    ])),
]

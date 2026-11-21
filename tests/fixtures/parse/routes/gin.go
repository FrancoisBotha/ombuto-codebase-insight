package api

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

type UserHandler struct{}

func (h *UserHandler) List(c *gin.Context) {
	c.JSON(http.StatusOK, nil)
}

func ping(c *gin.Context) {
	c.String(http.StatusOK, "pong")
}

func createUser(c *gin.Context) {}

func Router(h *UserHandler) *gin.Engine {
	r := gin.Default()
	r.GET("/ping", ping)

	api := r.Group("/api")
	v1 := api.Group("/v1")
	{
		v1.GET("/users", h.List)
		v1.POST("/users", createUser)
		v1.DELETE("/users/:id", func(c *gin.Context) {})
	}
	r.Any("/any", ping)
	r.Handle("PATCH", "/patched", ping)
	c := r.Group("/ignored")
	_ = c
	return r
}

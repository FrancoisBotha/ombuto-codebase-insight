package model

import "io"

type Car struct {
	Vehicle
	*Base
	io.Reader
	Name    string
	engine  *Engine
	Wheels  []Wheel
	X, y    int
	Tags    map[string]Tag `json:"tags"`
	options pkg.Options
}

type Shape interface {
	io.Closer
	Mover
	Area() float64
	Bounds() (Rect, error)
	reset()
}

func (c *Car) Start() *Status {
	return nil
}

func NewCar(e *Engine) (*Car, error) {
	return nil, nil
}

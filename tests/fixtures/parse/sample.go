// Package demo is a fixture.
package demo

import "fmt"

// Shape is a shape.
type Shape interface {
	Area() float64
}

// Point is a point.
type Point struct {
	X, Y int
}

type ID = int

const Max = 10

var count int

// Add adds n and m.
func Add(n, m int) int {
	if n > 0 && m > 0 || n < -5 {
		for i := 0; i < n; i++ {
			count += i
		}
	} else if n == 0 {
		count = 0
	} else {
		count--
	}
	return count
}

// Scale scales the point.
func (p *Point) Scale(k int) {
	switch k {
	case 1, 2:
		p.X *= k
	default:
		p.X = 0
	}
	for p.X > 0 {
		p.X--
		p.Scale(k - 1)
	}
}

func loop(ch chan int, xs []int) {
outer:
	for _, x := range xs {
		select {
		case v := <-ch:
			fmt.Println(v)
		default:
			break outer
		}
		if x == 3 {
			continue outer
		}
		f := func(a int) int {
			if a > 0 {
				return a
			}
			return a - 1
		}
		_ = f
	}
}

package main

import (
	"os"
	"strconv"
)

func main() {
	n, _ := strconv.Atoi("42")
	_ = os.Setenv("N", strconv.Itoa(n))
	os.Remove("tmp.txt")
}

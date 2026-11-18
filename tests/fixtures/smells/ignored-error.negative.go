package main

import (
	"fmt"
	"os"
	"strconv"
)

func main() {
	n, err := strconv.Atoi("42")
	if err != nil {
		return
	}
	for _, v := range []int{n} {
		fmt.Println(v)
	}
	if err := os.Remove("tmp.txt"); err != nil {
		fmt.Println(err)
	}
	// _ = os.Remove("x")
}

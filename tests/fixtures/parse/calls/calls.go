package service

import (
	"fmt"
	"strings"
)

type Service struct {
	repo Repo
}

func NewService(repo Repo) *Service {
	return &Service{repo: repo}
}

func (s *Service) Load(id string) (*Item, error) {
	item, err := s.repo.Find(id)
	if err != nil {
		return nil, fmt.Errorf("load: %w", err)
	}
	s.validate(item)
	helper(item)
	key := strings.ToUpper(id)
	cfg := models.Config{Name: key}
	_ = cfg
	return &Item{ID: id}, nil
}

func (s *Service) validate(item *Item) {
	fmt.Println(item)
}

func factorial(n int) int {
	if n <= 1 {
		return 1
	}
	return n * factorial(n-1)
}

func each(items []Item) {
	for _, i := range items {
		func() { process(i) }()
	}
	names := []string{}
	_ = names
}

var defaultService = NewService(nil)

module example.com/demo

go 1.21

require (
	github.com/google/uuid v1.4.0
	github.com/stretchr/testify v1.8.4
	golang.org/x/sync v0.5.0 // indirect
)

require github.com/pkg/errors v0.9.1 // pinned for wrapping

require (
	github.com/davecgh/go-spew v1.1.1 // indirect
	github.com/pmezard/go-difflib v1.0.0 // indirect
	gopkg.in/yaml.v3 v3.0.1 // indirect
)

replace example.com/old => example.com/new v1.0.0

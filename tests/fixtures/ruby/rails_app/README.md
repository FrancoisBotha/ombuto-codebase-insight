# rails_app fixture (RAILS-003, epic 31)

A small Rails 8.1 app for the Rails convention rules: controllers (a
namespaced `Admin::UsersController`, `ApplicationController` with
`before_action`), models with callbacks and validations, a service, concerns,
a job, a Sidekiq worker, a mailer, a channel, initializers,
`inflections.rb` with an `API` acronym, `spec/` and `test/` files, and a
`config/routes.rb` that uses the whole route DSL of epic 31 §3 (plus
`config/routes/billing.rb`, pulled in with `draw :billing`). The last block
of `routes.rb` holds dynamic routes (a loop, a variable and an `ENV`
conditional) that the static parser skips and counts.

`rails_routes.txt` is the app's `bin/rails routes` output, generated once and
committed so no Ruby is needed at test time. It was produced on Windows with
Ruby 3.3 and Rails 8.1.3.1, with `ENABLE_BETA` unset:

```sh
bundle lock --local
ruby bin/rails routes > rails_routes.txt
```

Regenerate it the same way after changing `config/routes.rb` (then delete the
`tmp/` and `log/` folders Rails creates). The Sidekiq gem is not in the
Gemfile: the worker is only parsed, never loaded.

module ReportsEngine
  class Engine < ::Rails::Engine
    isolate_namespace ReportsEngine

    # Its own root, so it does not pick up the app's config/routes.rb.
    config.root = __dir__
  end
end

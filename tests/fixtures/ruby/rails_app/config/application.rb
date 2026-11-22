require_relative "boot"

require "rails"
require "active_model/railtie"
require "active_job/railtie"
require "active_record/railtie"
require "action_controller/railtie"
require "action_mailer/railtie"
require "action_cable/engine"

require_relative "../lib/reports_engine/engine"

module Shop
  class Application < Rails::Application
    config.load_defaults 8.1
    config.autoload_lib(ignore: %w(assets tasks reports_engine))
    config.active_job.queue_adapter = :async
  end
end

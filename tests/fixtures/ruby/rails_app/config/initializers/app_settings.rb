Rails.application.config.x.support_email = "support@example.com"
Rails.application.config.x.report_retention_days = 30

if defined?(Sidekiq)
  Sidekiq.configure_server do |config|
    config.redis = { url: ENV.fetch("REDIS_URL", "redis://localhost:6379/0") }
  end
end

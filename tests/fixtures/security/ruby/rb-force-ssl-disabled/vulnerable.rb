# Fixture for rb-force-ssl-disabled. Never executed.
Rails.application.configure do
  config.force_ssl = false # expect-match
end

Rails.application.config.force_ssl = false # expect-match

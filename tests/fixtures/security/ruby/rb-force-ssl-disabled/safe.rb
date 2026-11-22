# Safe counterpart for rb-force-ssl-disabled: SSL forced.
Rails.application.configure do
  config.force_ssl = true
  config.assume_ssl = true
  config.consider_all_requests_local = false
end

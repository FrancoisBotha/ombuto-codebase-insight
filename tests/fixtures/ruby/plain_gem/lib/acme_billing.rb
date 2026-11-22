# frozen_string_literal: true

require "json"
require_relative "acme_billing/version"
require "acme_billing/invoice"
require "acme_billing/schema"

# Billing for Acme.
module AcmeBilling
  class Error < StandardError; end
end

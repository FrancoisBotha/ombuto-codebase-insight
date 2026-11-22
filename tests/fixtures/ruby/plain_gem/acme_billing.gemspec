# frozen_string_literal: true

require_relative "lib/acme_billing/version"

Gem::Specification.new do |spec|
  spec.name = "acme_billing"
  spec.version = AcmeBilling::VERSION
  spec.summary = "Invoices for the plain gem fixture"
  spec.files = Dir["lib/**/*.rb", "generated/**/*.rb"]
  spec.require_paths = %w[lib generated]
  spec.bindir = "bin"
  spec.executables = ["acme_billing"]
  spec.add_dependency "bigdecimal", "~> 3.1"
end

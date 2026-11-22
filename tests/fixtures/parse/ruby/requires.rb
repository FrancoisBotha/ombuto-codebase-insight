# frozen_string_literal: true
# Import extraction golden fixture (RUBY-003, NFR-061): literal requires among
# the tricky syntax. Line numbers are asserted by the golden test.
require "json"
require_relative "support/helpers"
require('set')
load "tasks/setup.rb"
require_relative '../shared/base', 'ignored'
require "debug" if ENV["DEBUG"]
require "pry" unless ENV["CI"]
Kernel.require "kernel_style"
require "#{__dir__}/interpolated"
require File.expand_path("computed", __dir__)
require_relative %q(percent/q)
config.require "not_kernel"
NOTES = <<~ONE + <<~TWO
  require "inside_heredoc"
ONE
  load "also_heredoc.rb"
TWO
WORDS = %w[require load require_relative]
KINDS = %i[require load]

module Loader
  class << self
    def boot!
      require "lazy/loaded"
      @booted&.call
    rescue LoadError
      retry_count = (retry_count || 0) + 1
      retry if retry_count < 2
    ensure
      load "cleanup.rb"
    end
  end

  define_method(:plugin) { |name| require "plugins/#{name}" }
end

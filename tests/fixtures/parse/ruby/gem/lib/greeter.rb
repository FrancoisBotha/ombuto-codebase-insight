# frozen_string_literal: true

require_relative 'greeter/version'
require_relative 'greeter/formatter'
require_relative 'greeter/hello'

# Top-level namespace of the greeter gem (plain Ruby gem fixture, RUBY-004).
module Greeter
  # Greets everyone in a list.
  def self.greet_all(names)
    hello = Hello.new(Formatter.new(upcase: true))
    names.map { |n| hello.greet n }
  end

  def self.version_string
    "greeter #{VERSION}"
  end
end

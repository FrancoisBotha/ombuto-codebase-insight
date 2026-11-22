# frozen_string_literal: true

require_relative 'lib/greeter/version'

Gem::Specification.new do |spec|
  spec.name = 'greeter'
  spec.version = Greeter::VERSION
  spec.summary = 'Says hello'
  spec.authors = ['Fixture']
  spec.files = Dir['lib/**/*.rb']
  spec.bindir = 'bin'
  spec.executables = ['greet']
  spec.require_paths = ['lib']
end

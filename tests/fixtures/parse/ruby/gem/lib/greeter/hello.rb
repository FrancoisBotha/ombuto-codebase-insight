# frozen_string_literal: true

module Greeter
  # Base greeting behaviour.
  class Base
    def initialize(formatter)
      @formatter = formatter
    end

    def greet(name)
      @formatter&.format("Hello, #{name}")
    end
  end

  # Says hello, retrying a flaky formatter.
  class Hello < Base
    class << self
      def build
        new(Formatter.default)
      end

      def loud
        build.tap { |h| h.send(:volume=, 11) }
      end
    end

    def initialize(formatter)
      super
      @tries = 0
    end

    def greet(name)
      log "greeting #{name}" if verbose?
      super(name.strip)
    rescue IOError
      @tries += 1
      retry if @tries < 3
      fallback name
    ensure
      tidy
    end

    define_method(:wave) { |name| public_send(:greet, name) }

    def shout(name)
      __send__('greet', name)&.upcase
    end

    def verbose?
      false
    end

    private

    def log(message)
      Kernel.puts message
    end

    def fallback(name)
      "Hi #{name}"
    end

    def tidy; end
  end
end

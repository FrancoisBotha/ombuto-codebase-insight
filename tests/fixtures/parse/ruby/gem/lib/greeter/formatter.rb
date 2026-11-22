# frozen_string_literal: true

module Greeter
  # Formats greetings.
  class Formatter
    STYLES = %w[plain loud].freeze
    SYMBOLS = %i[plain loud].freeze

    def self.default
      new
    end

    def initialize(upcase: false)
      @upcase = upcase
    end

    def format(text)
      text = decorate text unless text.empty?
      @upcase ? text.upcase : text
    end

    def banner(name)
      <<~ONE + <<~TWO
        Hello #{name}
      ONE
        #{footer}
      TWO
    end

    private

    def decorate(text)
      "* #{text} *"
    end

    def footer
      '--'
    end
  end
end

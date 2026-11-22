# frozen_string_literal: true

require "thor"

module Acme
  # Thor CLI golden fixture (RUBY-007, NFR-061).
  class CLI < Thor
    class << self
      def exit_on_failure?
        true
      end
    end

    desc "greet NAME", "Say hello"
    method_option :loud, type: :boolean
    def greet(name)
      msg = "hi #{name}"
      say(options[:loud] ? msg.upcase : msg) unless name.empty?
    end

    desc "report", <<~TXT
      Print the report
    TXT
    def report
      puts %w[a b].join&.strip
    end

    def untitled; end

    no_commands do
      desc "hidden", "never a command"
      def hidden; end
    end

    private

    desc "secret", "private methods are not commands"
    def secret; end
  end

  class Plain
    def self.desc(*); end

    desc "nope", "not a Thor class"
    def nope; end
  end
end

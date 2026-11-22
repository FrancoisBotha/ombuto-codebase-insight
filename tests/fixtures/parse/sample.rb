# frozen_string_literal: true

# Billing namespace.
module Billing
  RATE = 0.2
  ROUND = ->(x) { x.round(2) }
  TAGS = %w[draft sent paid].freeze
  KINDS = %i[one two].freeze

  # An invoice.
  # @see Billing
  class Invoice < Base
    attr_reader :total

    # Builds an invoice.
    # @param attrs [Hash]
    # @return [Invoice]
    def self.build(attrs = {})
      new(**attrs) if attrs.any?
    end

    class << self
      def from_json(json, strict: false)
        data = parse json
        return nil unless data
        data[:lines]&.each do |line|
          raise ArgumentError, "bad line" if strict && line.nil?
        end
        new(data)
      end

      private

      def parse(json)
        JSON.parse(json)
      rescue JSON::ParserError
        nil
      end
    end

    def initialize(lines)
      @lines = lines
    end

    def sum
      total = 0
      @lines.each do |l|
        if l.taxable? && !l.void?
          total += l.amount * (1 + RATE)
        elsif l.void? || l.refunded? || l.amount.zero?
          next
        else
          total += l.amount
        end
      end
      total
    end

    def kind(code)
      case code
      when 1 then :one
      when 2, 3 then :many
      else :none
      end
    end

    def shape(value)
      case value
      in { type: :circle, r: } then r
      in [x, y] if x > y then x
      end
    end

    def render
      text = <<~HEAD + <<~BODY
        Invoice #{id}
      HEAD
        Total: #{sum}
      BODY
      puts text, sep: "\n"
      text
    end

    def deliver(attempts = 3)
      tries = 0
      begin
        tries += 1
        send_mail
      rescue Timeout::Error, IOError => e
        retry if tries < attempts
        log e
      rescue StandardError
        raise
      ensure
        close
      end
    end

    def ratio(a, b)
      b.zero? ? 0 : a / b
    end

    def countdown(n)
      return 0 if n <= 0
      n -= 1 while n > 10
      n -= 2 until n.even?
      countdown(n - 1)
    end

    define_method(:paid?) { |at = nil| status == :paid || (at && at < Time.now) }

    protected

    def compare(other)
      total <=> other.total
    end

    private

    def secret; end

    public

    def visible; end

    private def tidy
      @lines.compact!
    end

    def helper; end
    private :helper
  end
end

class Admin::UsersController < ApplicationController
  def index
    @users = User.all unless params[:none]
  end
end

def top_level(x)
  x and x.ok? or fallback
end

# frozen_string_literal: true

require "bigdecimal"
require_relative "line_item"

module AcmeBilling
  # An invoice made of line items.
  class Invoice
    STATES = %w[draft sent paid].freeze

    class << self
      def build(lines) = new(lines.map { |l| LineItem.new(**l) })
    end

    def initialize(lines)
      @lines = lines
    end

    def total
      @lines.sum(&:amount)
    end

    def first_amount
      @lines.first&.amount
    end
  end
end

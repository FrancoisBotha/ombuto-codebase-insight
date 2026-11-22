# frozen_string_literal: true

require_relative "invoice"

module AcmeBilling
  # One invoice line.
  class LineItem
    attr_reader :amount

    def initialize(amount:)
      @amount = BigDecimal(amount.to_s)
    end
  end
end

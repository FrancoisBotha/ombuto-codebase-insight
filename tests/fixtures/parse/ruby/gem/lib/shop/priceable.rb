# frozen_string_literal: true

module Shop
  # Mixed into records that have a price.
  module Priceable
    attr_accessor :price

    def total(qty)
      price * qty
    end
  end
end

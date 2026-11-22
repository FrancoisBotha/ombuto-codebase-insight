# frozen_string_literal: true

module Shop
  # A sellable item.
  class Item < Base
    include Priceable
    include Comparable
    attr_reader :name

    def initialize(name)
      super()
      @name = name
    end

    def <=>(other)
      name <=> other.name
    end
  end
end

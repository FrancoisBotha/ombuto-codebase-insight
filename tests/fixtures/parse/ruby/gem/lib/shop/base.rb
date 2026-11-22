# frozen_string_literal: true

module Shop
  # Base of every record.
  class Base
    attr_reader :id

    def initialize(id = nil)
      @id = id
    end
  end
end

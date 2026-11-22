# frozen_string_literal: true

# Reopens Shop::Item (lib/shop/item.rb).
module Shop
  class Item
    attr_reader :name
    attr_writer :note

    def label
      "#{name}: #{price}"
    end
  end
end

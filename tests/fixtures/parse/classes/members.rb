# frozen_string_literal: true

# Class members and type references for Ruby (RUBY-005): superclasses,
# include / extend / prepend mixins (with and without parentheses), attr_*
# fields with visibility, `class << self`, define_method and a reopened class.
module Shop
  # Prices things.
  module Priceable
    include Comparable
    attr_accessor :price

    def discounted(rate)
      price * (1 - rate) unless rate.nil?
    end
  end

  class Item < Base
    include Comparable, Priceable
    extend Forwardable
    prepend(Shop::Audited)
    include Enumerable if defined?(Enumerable)

    attr_reader :name, "sku"
    attr_writer :note
    attr_accessor :qty
    attr_reader :qty

    class << self
      include Shop::Registry
      attr_accessor :registry

      def build(name)
        new(name)
      end
    end

    def initialize(name)
      @name = name
    end

    def label
      <<~TEXT
        #{name} (#{sku})
      TEXT
    end

    define_method(:paid?) { |at = nil| note&.paid? || at }

    private

    attr_reader :secret

    def tidy; end
  end

  class Bundle < ::Shop::Item
    extend self
    include Module.new
    public attr_reader :parts
    private attr_writer :token
  end

  class Box < Struct.new(:w, :h); end
end

class Shop::Item
  attr_reader :name

  def reopened
    name
  end
end

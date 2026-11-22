# Support file for calls.rb (RUBY-004): the superclass of Shop::Cart, a
# Shop::Pricing that lexical constant lookup finds before the top-level
# ::Pricing, and that top-level Pricing (no initialize).
module Shop
  class Base
    def self.create
      new([])
    end

    def initialize(items); end

    def total(sum)
      sum
    end

    def apply(a, b); end

    def round(x)
      x
    end
  end

  class Pricing
    def self.lookup(kind)
      kind
    end

    def initialize; end

    def rate; end
  end
end

class Pricing
  def self.lookup; end
end

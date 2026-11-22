# Call sites (RUBY-004, FR-181, NFR-061): golden fixture for
# tests/unit/worker/parse/callSites.ruby.test.js and
# tests/unit/worker/transform/callEdges.ruby.test.js (with calls_base.rb and
# calls_ext.rb).
module Shop
  class Cart < Base
    TAGS = %w[a b].freeze

    class << self
      def build(items)
        new(items)
      end

      def make
        discount
        build([])
        create
      end
    end

    def self.empty
      self.new([])
    end

    def initialize(items)
      super
      @items = items
    end

    def total(tax = default_tax)
      sum = 0
      @items.each { |item| sum += item.price }
      discount
      apply(sum, tax)
      apply sum, tax
      self.round sum
      @items.first&.price
      Pricing.lookup(:standard)
      Shop::Pricing.new.rate
      ::Pricing.new
      super(sum)
      super()
      super.round
      sum
    end

    def dispatch(name)
      send(:apply, 1, 2)
      public_send("discount")
      __send__ :round, 3
      send(name)
      helper.send(:apply)
    end

    def render
      text = <<~ONE + <<~TWO
        #{header}
      ONE
        #{footer(1)}
      TWO
      text
    end

    def checks(value)
      notify if value
      warn_user unless value
      case value
      in { kind:, size: } then kind.to_s + size.to_s
      in [first, *] then first
      end
      for x in TAGS do x end
      begin
        JSON.parse(value)
      rescue IOError => e
        log e
        retry
      ensure
        close
      end
    end

    def reset
      empty
    end

    def setter
      self.count = 1
      self.count += 1
    end

    def count=(value); end

    def discount; end

    def header; end

    define_method(:quick) { discount }

    private def warn_user; end
  end
end

def default_tax
  0.2
end

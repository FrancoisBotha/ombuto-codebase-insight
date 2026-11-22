# Support file for calls.rb (RUBY-004): reopens Shop::Cart. `notify` is
# defined only here (a call from calls.rb resolves to it); `header` is defined
# in both files (a monkey patch: the call stays unresolved).
module Shop
  class Cart
    def notify; end

    def header; end
  end
end

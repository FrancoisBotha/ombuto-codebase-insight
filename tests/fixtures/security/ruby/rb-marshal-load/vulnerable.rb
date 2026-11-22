# Fixture for rb-marshal-load. Never executed.
class CartsController < ApplicationController
  def show
    @cart = Marshal.load(Base64.decode64(cookies[:cart])) # expect-match
  end

  def restore(blob)
    Marshal.restore(blob) # expect-match
  end
end

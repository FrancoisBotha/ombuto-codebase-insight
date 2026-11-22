# Safe counterpart for rb-marshal-load: JSON and encrypted cookies.
class CartsController < ApplicationController
  def show
    @cart = JSON.parse(cookies.encrypted[:cart] || "{}")
  end

  def dump(cart)
    Marshal.dump(cart)
  end
end

# error-handling/swallowed-exception: nothing in this file may be reported.
# User, Order and AuditLog resolve to ActiveRecord models in the test.
class Checkout
  # comment
  def commented(params)
    begin
      Order.create!(params)
    rescue => e
      # duplicates are fine, the first order wins
    end
  end

  # intent name
  def intent(params)
    Order.create!(params)
  rescue => _ignored
    nil
  end

  # optional binding: a bare rescue names no variable
  def bare(params)
    Order.create!(params)
  rescue
    nil
  end

  # cleanup
  def cleanup
    begin
      AuditLog.connection.close
    rescue => e
    end
  end

  # value-error-only (also not a catch-all)
  def value_error(params)
    begin
      Order.create!(params)
    rescue ArgumentError, KeyError => e
    end
  end

  # optional import
  def optional
    begin
      require 'oj'
    rescue => e
    end
  end

  # the handler does something
  def handled(params)
    Order.create!(params)
  rescue => e
    Rails.logger.warn(e.message)
  end

  # in finally (ensure)
  def in_ensure(params)
    Order.create!(params)
  ensure
    begin
      AuditLog.create!(params)
    rescue => e
    end
  end

  # no side effect
  def lookup(id)
    begin
      User.find(id)
    rescue => e
    end
  end
end

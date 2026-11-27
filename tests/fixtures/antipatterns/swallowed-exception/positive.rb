# error-handling/swallowed-exception: every handler listed in expected.json fires.
# User, Order and AuditLog resolve to ActiveRecord models in the test.
class Checkout
  def place(params)
    begin
      Order.create!(params)
    rescue => e
    end
  end

  def record(event)
    AuditLog.insert_all([event])
  rescue StandardError => e
    nil
  end

  def destroy_user(id)
    begin
      User.destroy(id)
    rescue Exception => ex
      nil
    end
  end
end

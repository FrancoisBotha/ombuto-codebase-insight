# error-handling/swallowed-exception: ambiguous, so no finding.
# The receiver is not a known model, the method is dispatched dynamically, or
# the rescued classes can't be read, so the rule stays silent.
class Sync
  ERRORS = [IOError, StandardError].freeze

  def save(user)
    begin
      user.save!
    rescue => e
    end
  end

  def dispatch(name)
    begin
      Order.send(name)
    rescue => e
    end
  end

  def splat(params)
    begin
      Order.create!(params)
    rescue *ERRORS => e
    end
  end

  def unknown_constant(params)
    begin
      Invoice.create!(params)
    rescue => e
    end
  end
end

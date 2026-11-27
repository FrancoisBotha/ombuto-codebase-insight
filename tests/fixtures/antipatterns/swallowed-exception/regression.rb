# error-handling/swallowed-exception: regression, so no finding.
# The deliberate idioms: a lookup that may find nothing, and the `rescue nil`
# modifier that turns a failed lookup into nil.
class Lookup
  def by_email(email)
    begin
      User.find_by!(email: email)
    rescue => e
    end
  end

  def by_id(id)
    User.find(id) rescue nil
  end
end

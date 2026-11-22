module ApplicationHelper
  def page_title(title = nil)
    [title, "Shop"].compact.join(" | ")
  end
end

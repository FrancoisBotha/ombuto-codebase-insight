# Safe counterpart for rb-html-safe: constants, escaped and sanitised values.
module ProfilesHelper
  def divider
    "<hr>".html_safe
  end

  def bio
    h(params[:bio])
  end

  def note
    raw "<br>"
  end
end

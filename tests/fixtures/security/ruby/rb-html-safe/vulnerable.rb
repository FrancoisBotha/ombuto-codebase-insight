# Fixture for rb-html-safe. Never executed.
module ProfilesHelper
  def bio
    params[:bio].html_safe # expect-match
  end

  def note
    raw cookies[:note] # expect-match
  end

  def greeting
    "<p>Hello #{params[:name]}</p>".html_safe # expect-match
  end
end

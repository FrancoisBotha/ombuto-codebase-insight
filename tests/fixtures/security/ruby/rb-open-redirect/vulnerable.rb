# Fixture for rb-open-redirect. Never executed.
class SessionsController < ApplicationController
  def create
    redirect_to params[:return_to] # expect-match
  end

  def back
    target = request.referer
    redirect_to target # expect-match
  end
end

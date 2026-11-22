# Safe counterpart for rb-open-redirect: route helpers and same-host redirects.
class SessionsController < ApplicationController
  def create
    redirect_to root_path
  end

  def show
    redirect_to user_path(params[:id])
  end

  def back
    redirect_to params[:return_to], allow_other_host: false
  end
end

class ApplicationController < ActionController::Base
  include Authentication

  before_action :authenticate_user!
  before_action :set_locale
  helper_method :current_user

  private

  def set_locale
    I18n.locale = params[:locale] || I18n.default_locale
  end
end

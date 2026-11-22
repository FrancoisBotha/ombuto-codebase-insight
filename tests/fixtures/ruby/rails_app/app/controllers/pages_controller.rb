class PagesController < ApplicationController
  skip_before_action :authenticate_user!, only: [:about, :terms, :privacy]

  def about; end

  def contact
    UserMailer.contact(params[:email]).deliver_later
    redirect_to about_path
  end

  def terms; end

  def privacy; end
end

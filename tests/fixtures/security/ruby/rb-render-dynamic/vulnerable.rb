# Fixture for rb-render-dynamic. Never executed.
class PagesController < ApplicationController
  def preview
    render inline: params[:template] # expect-match
  end

  def show
    render file: "app/views/pages/#{params[:page]}" # expect-match
  end

  def legacy
    render :inline => params[:body], :layout => false # expect-match
  end
end

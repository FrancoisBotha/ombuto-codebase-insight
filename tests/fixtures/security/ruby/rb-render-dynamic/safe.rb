# Safe counterpart for rb-render-dynamic: fixed templates and locals.
class PagesController < ApplicationController
  def preview
    render inline: "<p><%= title %></p>", locals: { title: params[:title] }
  end

  def show
    render file: Rails.root.join("public", "404.html")
  end

  def page
    render :show, locals: { page: params[:page] }
  end
end

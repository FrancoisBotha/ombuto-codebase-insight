# Fixture for rb-sql-interpolation. Never executed.
class UsersController < ApplicationController
  def index
    @users = User.where("name = '#{params[:name]}'") # expect-match
    @admins = User.where("role = " + params[:role]) # expect-match
    @sorted = User.order("#{params[:sort]} ASC") # expect-match
  end

  def report(id)
    User.find_by_sql("SELECT * FROM users WHERE id = #{id}") # expect-match
  end
end

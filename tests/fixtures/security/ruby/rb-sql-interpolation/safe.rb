# Safe counterpart for rb-sql-interpolation: bound values and hash conditions.
class UsersController < ApplicationController
  def index
    @users = User.where("name = ?", params[:name])
    @admins = User.where(role: params[:role])
    @active = User.where("active = true").order(:created_at)
    @filtered = User.where(params.permit(:name, :role))
  end

  def report(id)
    User.find_by_sql(["SELECT * FROM users WHERE id = ?", id])
  end
end

# Safe counterpart for rb-mass-assignment: an explicit permit list.
class UsersController < ApplicationController
  def create
    @user = User.create(user_params)
  end

  private

  def user_params
    params.require(:user).permit(:name, :email)
  end
end

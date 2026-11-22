# Fixture for rb-mass-assignment. Never executed.
class UsersController < ApplicationController
  def create
    @user = User.create(params.require(:user).permit!) # expect-match
  end

  def update
    attrs = params.permit! # expect-match
    @user.update(attrs)
  end
end

class UsersController < ApplicationController
  before_action :load_user, only: [:show, :edit, :update, :destroy, :activate, :card]

  def index
    @users = User.order(:name)
  end

  def show; end

  def new
    @user = User.new
  end

  def create
    @user = UserSignupService.new(user_params).call
    if @user.persisted?
      UserMailer.welcome(@user).deliver_later
      redirect_to @user
    else
      render :new
    end
  end

  def edit; end

  def update
    @user.update(user_params)
    redirect_to @user
  end

  def destroy
    @user.destroy
    redirect_to users_path
  end

  def activate
    @user.activate!
    ReportJob.perform_later(@user.id)
    redirect_to @user
  end

  def search
    @users = User.where("name LIKE ?", "%#{params[:q]}%")
  end

  def card; end

  private

  def load_user
    @user = User.find(params[:id])
  end

  def user_params
    params.require(:user).permit(:name, :email)
  end
end

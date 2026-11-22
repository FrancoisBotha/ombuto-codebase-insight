module Admin
  class UsersController < BaseController
    def index
      @users = User.all
    end

    def show
      @user = User.find(params[:id])
    end

    def update
      User.find(params[:id]).update(params.require(:user).permit(:admin))
      redirect_to admin_users_path
    end
  end
end

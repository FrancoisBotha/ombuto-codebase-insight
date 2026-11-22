module API
  module V1
    class UsersController < ApplicationController
      skip_before_action :authenticate_user!

      def index
        render json: User.all
      end

      def show
        render json: User.find(params[:id])
      end

      def me
        render json: current_user
      end
    end
  end
end

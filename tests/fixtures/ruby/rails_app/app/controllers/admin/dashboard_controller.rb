class Admin::DashboardController < Admin::BaseController
  def index
    @user_count = User.count
  end

  def stats
    render json: { users: User.count, posts: Post.count }
  end
end

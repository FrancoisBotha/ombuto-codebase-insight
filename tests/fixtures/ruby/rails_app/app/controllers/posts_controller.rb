class PostsController < ApplicationController
  def index
    @posts = Post.where(user_id: params[:user_id])
  end

  def create
    post = Post.create!(params.require(:post).permit(:title, :body).merge(user_id: params[:user_id]))
    redirect_to user_posts_path(post.user)
  end
end

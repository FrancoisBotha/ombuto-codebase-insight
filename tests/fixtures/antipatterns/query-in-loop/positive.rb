# performance/query-in-loop, positive (XLAP-011): ActiveRecord model
# constants (User, Post, Comment resolve to app/models). Every marked line
# gives exactly one finding.
class PostsController < ApplicationController
  def index
    @posts = current_user.feed
    @posts.each do |post|
      post.author = User.find(post.author_id) # FIRES
    end
    @counts = @posts.map { |p| Comment.where(post_id: p.id).count } # FIRES
    for post in @posts
      Post.find_by(slug: post.slug) # FIRES
    end
  end
end

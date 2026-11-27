# performance/query-in-loop, regression (XLAP-011): false positives found
# while building the rule. None of these may give a finding.
class AccountsController < ApplicationController
  def index
    # The query is the loop's collection, not inside its block.
    User.where(active: true).find_each { |u| u.touch }
    Post.order(:created_at).each { |p| p.title.strip }
    # A transaction block is not a loop.
    ActiveRecord::Base.transaction do
      User.find(params[:id]).touch
    end
    # A block on a model call that is not an iteration.
    User.find(params[:id]).tap { |u| u.name.strip }
    # The query sits after the loop.
    ids = params[:items].map { |i| i[:id] }
    @users = User.where(id: ids).to_a
  end
end

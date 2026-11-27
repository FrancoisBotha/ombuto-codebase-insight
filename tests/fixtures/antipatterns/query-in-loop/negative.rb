# performance/query-in-loop, negative (XLAP-011): resolved ActiveRecord
# queries that must stay silent. Literal and range loops, jobs, migrations,
# seeds, and loops that already batch (includes, preload, IN lists).
class ReportsController < ApplicationController
  def index
    @user = User.find(params[:id])
    (1..5).each { |i| Post.find(i) }
    3.times { Post.first }
    %w[draft live].each { |s| Post.where(status: s).count }
    User.includes(:posts).each { |u| Post.where(user_id: u.id).count }
    User.preload(:comments).each { |u| Comment.where(user_id: u.id).count }
    params[:ids].each_slice(100) { |batch| Post.where("id IN (?)", batch).update_all(read: true) }
  end
end

class CleanupJob < ApplicationJob
  def perform(ids)
    ids.each { |id| User.find(id).touch }
  end
end

class BackfillPostsMigration < ActiveRecord::Migration[7.1]
  def up
    User.find_each { |u| Post.where(user_id: u.id).update_all(owner: u.name) }
  end
end

class DatabaseSeeder
  def run(names)
    names.each { |n| User.find_or_create_by(name: n) }
  end
end

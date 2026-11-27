# performance/query-in-loop, ambiguous (XLAP-011): each loop probably runs
# a query per item, but the rule can't prove it, so it reports nothing.
class FeedController < ApplicationController
  def index
    items = current_user.items
    # Not an ActiveRecord model constant (resolveModel says no).
    items.each { |i| Stripe::Customer.retrieve(i.customer_id) }
    items.each { |i| Rails.cache.fetch(i.key) }
    # Dynamic dispatch: the method is unknown.
    items.each { |i| User.send(:find, i.user_id) }
    # A bare `loop`: no collection to iterate.
    loop do
      break if User.find_by(id: items.pop).nil?
    end
    # An association on a record: the receiver is not a model constant.
    items.each { |i| i.user.posts.where(draft: true).count }
  end
end

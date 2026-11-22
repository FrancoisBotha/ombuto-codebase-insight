require "test_helper"

class PostTest < ActiveSupport::TestCase
  test "requires a title" do
    assert_not Post.new.valid?
  end
end

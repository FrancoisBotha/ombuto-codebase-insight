require "test_helper"

class UsersTest < ActionDispatch::IntegrationTest
  test "shows a user" do
    get user_path(users(:one))
    assert_response :success
  end
end

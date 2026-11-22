require "rails_helper"

RSpec.describe User do
  it "normalizes the email before save" do
    user = User.create!(email: " A@B.COM ")
    expect(user.email).to eq("a@b.com")
  end
end

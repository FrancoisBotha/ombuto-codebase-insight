require "rails_helper"

RSpec.describe UserSignupService do
  it "saves the user" do
    expect(UserSignupService.new(email: "a@b.com").call).to be_persisted
  end
end

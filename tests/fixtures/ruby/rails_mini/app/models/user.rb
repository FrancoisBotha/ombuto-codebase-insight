class User < ApplicationRecord
  include Trackable

  def welcome
    WelcomeService.new(self).call
  end
end

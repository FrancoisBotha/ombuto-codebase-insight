module Trackable
  extend ActiveSupport::Concern

  included do
    after_create :track_creation
  end

  def track_creation
    Rails.logger.info("created #{self.class.name} #{id}")
  end
end

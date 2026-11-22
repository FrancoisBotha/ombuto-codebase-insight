class Post < ApplicationRecord
  belongs_to :user

  validates :title, presence: true
  before_validation :strip_title

  scope :recent, -> { order(created_at: :desc).limit(10) }

  private

  def strip_title
    self.title = title.to_s.strip
  end
end

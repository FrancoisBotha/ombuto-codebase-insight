class User < ApplicationRecord
  include Trackable

  has_many :posts, dependent: :destroy

  validates :email, presence: true, uniqueness: true
  validate :email_domain_allowed

  before_save :normalize_email
  after_commit :sync_to_crm, on: :create

  def activate!
    update!(active: true)
  end

  def admin?
    role == "admin"
  end

  private

  def normalize_email
    self.email = email.to_s.strip.downcase
  end

  def email_domain_allowed
    errors.add(:email, "is not allowed") if email.to_s.end_with?("@example.invalid")
  end

  def sync_to_crm
    CrmSyncWorker.perform_async(id)
  end
end

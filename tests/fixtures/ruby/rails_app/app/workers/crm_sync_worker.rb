class CrmSyncWorker
  include Sidekiq::Job

  sidekiq_options queue: :low

  def perform(user_id)
    user = User.find(user_id)
    Rails.logger.info("syncing #{user.email}")
  end
end

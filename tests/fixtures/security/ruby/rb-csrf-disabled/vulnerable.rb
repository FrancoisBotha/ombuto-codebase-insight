# Fixture for rb-csrf-disabled. Never executed.
class WebhooksController < ApplicationController
  skip_before_action :verify_authenticity_token # expect-match
end

class PaymentsController < ApplicationController
  skip_forgery_protection # expect-match
end

class LegacyController < ApplicationController
  skip_before_action :authenticate_user!, :verify_authenticity_token, only: :create # expect-match
end

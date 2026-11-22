# Safe counterpart for rb-csrf-disabled: protection kept on.
class ApplicationController < ActionController::Base
  protect_from_forgery with: :exception
end

class PublicController < ApplicationController
  skip_before_action :authenticate_user!
end

class Api::BaseController < ActionController::API
end

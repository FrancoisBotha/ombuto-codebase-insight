class WelcomeService
  def initialize(user)
    @user = user
  end

  def call
    Formatter::Name.format(@user)
  end
end

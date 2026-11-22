class UserMailer < ApplicationMailer
  def welcome(user)
    @user = user
    mail(to: user.email, subject: "Welcome")
  end

  def report(user)
    @user = user
    mail(to: user.email, subject: "Your report")
  end

  def contact(email)
    mail(to: Rails.application.config.x.support_email, reply_to: email, subject: "Contact")
  end
end

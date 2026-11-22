# Fixture for rb-dynamic-dispatch. Never executed.
class ExportsController < ApplicationController
  def show
    @record.send(params[:method]) # expect-match
    @record.public_send(params[:attr]) # expect-match
    klass = params[:type].constantize # expect-match
    klass.new
  end
end

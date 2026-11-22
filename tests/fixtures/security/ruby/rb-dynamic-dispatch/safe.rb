# Safe counterpart for rb-dynamic-dispatch: fixed names and allow-listed choices.
class ExportsController < ApplicationController
  ALLOWED = %w[name email].freeze

  def show
    @record.send(:name)
    attr = ALLOWED.find { |a| a == params[:attr] } || "name"
    @record.public_send(attr)
    "CsvExport".constantize.new
  end
end

# Fixture for rb-yaml-load. Never executed.
require "yaml"

class ImportsController < ApplicationController
  def create
    data = YAML.load(params[:file].read) # expect-match
    settings = Psych.unsafe_load(request.body.read) # expect-match
    [data, settings]
  end
end

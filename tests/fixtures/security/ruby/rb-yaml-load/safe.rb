# Safe counterpart for rb-yaml-load: safe_load with listed classes.
require "yaml"

class ImportsController < ApplicationController
  def create
    data = YAML.safe_load(params[:file].read, permitted_classes: [Date])
    defaults = YAML.load("--- {}")
    [data, defaults]
  end
end

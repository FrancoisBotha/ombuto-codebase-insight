# Safe counterpart for rb-kernel-open: File.open and URI#open.
class FetchController < ApplicationController
  def show(url)
    body = URI.parse(url).open.read
    render plain: body
  end

  def local(path)
    File.open(path) { |f| f.read }
  end

  def settings
    open("config/settings.yml").read
  end
end

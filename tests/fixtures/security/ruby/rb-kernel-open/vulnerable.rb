# Fixture for rb-kernel-open. Never executed.
class FetchController < ApplicationController
  def show
    body = open(params[:url]).read # expect-match
    render plain: body
  end

  def local(path)
    Kernel.open(path) { |f| f.read } # expect-match
  end
end

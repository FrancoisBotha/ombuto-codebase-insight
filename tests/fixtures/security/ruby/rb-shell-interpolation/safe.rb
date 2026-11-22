# Safe counterpart for rb-shell-interpolation: argument lists and constant commands.
class BackupsController < ApplicationController
  def create(name, dir)
    system("tar", "czf", "/tmp/#{name}.tgz", dir)
    uptime = `uptime`
    today = %x(date)
    out, _status = Open3.capture2("grep", params[:q].to_s, "log.txt")
    [uptime, today, out]
  end
end

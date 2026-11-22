# Fixture for rb-shell-interpolation. Never executed.
class BackupsController < ApplicationController
  def create(name, dir, host)
    system("tar czf /tmp/#{name}.tgz #{dir}") # expect-match
    listing = `ls -la #{dir}` # expect-match
    ping = %x(ping -c 1 #{host}) # expect-match
    out, _status = Open3.capture2("grep #{params[:q]} log.txt") # expect-match
    [listing, ping, out]
  end
end

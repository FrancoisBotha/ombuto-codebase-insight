# Deliberately broken: the parameter list and the class never close.
class Broken
  def oops(
    puts "never closed"
end

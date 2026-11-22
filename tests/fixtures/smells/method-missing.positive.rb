class Ghost
  def method_missing(name, *args)
    name.to_s.start_with?("x") ? :x : super
  end
end

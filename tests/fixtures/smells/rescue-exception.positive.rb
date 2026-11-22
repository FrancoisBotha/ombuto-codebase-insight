def a
  risky
rescue Exception => e
  log e
end

def b
  begin
    risky
  rescue StandardError, ::Exception
    retry
  end
end

# rescue Exception in a comment
MSG = "rescue Exception => e"
def a
  risky
rescue MyException => e
  log e
rescue StandardError
  raise
end
rescue_from Exception, with: :handler
x = risky rescue ExceptionHandler
y = %q(rescue Exception)

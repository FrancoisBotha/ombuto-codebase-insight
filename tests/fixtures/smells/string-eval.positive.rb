eval("1 + 1")
eval "puts 1"
obj.instance_eval("@secret")
Foo.class_eval <<~RUBY
  def bar; end
RUBY
code = build
eval(code)
Kernel.eval(code)
binding.eval "x"
module_eval code

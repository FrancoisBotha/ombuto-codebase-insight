# frozen_string_literal: true
# TODO: split this file

=begin
FIXME: the block comment is not code
eval("inside a block comment")
=end

module Quality
  GREETING = "Hello #{"nested #{$name} quote"} # not a comment"
  WORDS = %w[alpha #beta gamma]
  SYMS = %i(one two)
  RAW = %q{it's {nested} #raw}
  INTERP = %Q|x #{1 + 1}|
  PAREN = %(rescue Exception)

  class << self
    def report(io = $stdout)
      io.puts <<~ONE, <<-TWO # HACK: two heredocs on one line
        first $global #{eval("x")}
      ONE
        second rescue Exception
        TWO
      io&.flush unless io.nil?
    end
  end

  class Runner
    define_method(:go) { |x| x * 2 }

    def call(code)
      eval code # rubocop:disable Security/Eval
      $last_run = Time.now if code
    rescue Exception => e
      retry if e.is_a?(IOError)
    ensure
      cleanup
    end

    def fetch
      load_remote
    rescue
      nil
    end

    def method_missing(name, *args)
      name == :x ? 1 : super
    end

    private

    def cleanup; end

    def unused_helper # XXX: nobody calls this
      puts 'done'
    end
  end
end

__END__
TODO: data section, not a comment
eval("data")

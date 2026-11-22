# frozen_string_literal: true

# Entry points golden fixture (RUBY-007, NFR-061): a script with a main
# block, among %w / %i literals, class << self, &., heredocs, modifier
# if / unless and rescue / ensure / retry.
WORDS = %w[alpha beta].freeze
KINDS = %i[draft paid].freeze

class Report
  class << self
    def render(rows)
      rows&.map { |r| r.to_s }
    end
  end

  def run(argv)
    attempts = 0
    begin
      puts Report.render argv
    rescue IOError
      attempts += 1
      retry if attempts < 3
    ensure
      $stdout.flush
    end
  end

  def self_check
    if __FILE__ == $0
      warn "nested checks are not entry points"
    end
  end
end

def banner
  <<~ONE + <<~TWO
    report
  ONE
    v1
  TWO
end

if __FILE__ == $PROGRAM_NAME
  puts banner unless ENV["QUIET"]
  Report.new.run(ARGV)
end

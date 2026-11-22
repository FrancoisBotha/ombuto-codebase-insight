# frozen_string_literal: true

require "optparse"
require "acme_billing"
load "acme_billing/defaults.rb"

begin
  require "acme_billing/plugins"
rescue LoadError
  nil
end

module AcmeBilling
  # Command line entry point.
  class CLI
    def run(argv)
      OptionParser.new.parse!(argv)
      puts Invoice.build([]).total
    end
  end
end

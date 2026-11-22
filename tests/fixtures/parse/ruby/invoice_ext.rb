# Reopens Billing::Invoice (defined in sample.rb) to add a helper.
module Billing
  class Invoice
    def reopened_helper
      lines.size
    end
  end
end

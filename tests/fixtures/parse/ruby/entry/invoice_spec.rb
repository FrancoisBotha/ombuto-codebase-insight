# frozen_string_literal: true

# RSpec golden fixture (RUBY-007, NFR-061).
require_relative "../lib/invoice"

RSpec.describe Invoice do
  let(:rows) { %w[a b] }

  describe ".build" do
    it "sums its lines" do
      expect(Invoice.build(rows)&.total).to eq(2)
    end

    specify 'empty invoices are zero' do
      expect(Invoice.build([]).total).to eq 0 unless rows.empty?
    end

    it { is_expected.to be_frozen }

    example("renders heredocs") do
      expect(<<~A + <<~B).to eq("x\ny\n")
        it "is not a test, it is heredoc text"
      A
        y
      B
    end
  end
end

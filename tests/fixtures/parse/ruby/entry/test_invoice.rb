# frozen_string_literal: true

# Minitest golden fixture (RUBY-007, NFR-061).
require "minitest/autorun"
require_relative "../lib/invoice"

class InvoiceTest < Minitest::Test
  def setup
    @rows = %i[a b]
  end

  def test_total
    assert_equal 2, Invoice.build(@rows)&.total
  end

  test "frozen" do
    assert Invoice.build([]).frozen? unless @rows.nil?
  end

  private

  def build_rows
    @rows
  end
end

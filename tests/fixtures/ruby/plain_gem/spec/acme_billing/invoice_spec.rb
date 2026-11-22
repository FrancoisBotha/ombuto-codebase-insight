# frozen_string_literal: true

require_relative "../spec_helper"

RSpec.describe AcmeBilling::Invoice do
  it "sums its lines" do
    expect(described_class.build([{ amount: 2 }]).total).to eq(2)
  end
end

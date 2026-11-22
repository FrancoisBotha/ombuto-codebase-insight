# frozen_string_literal: true

require_relative '../../lib/greeter'

RSpec.describe Greeter::Hello do
  it 'greets by name' do
    expect(described_class.build.greet('Ada')).to include('Ada')
  end
end

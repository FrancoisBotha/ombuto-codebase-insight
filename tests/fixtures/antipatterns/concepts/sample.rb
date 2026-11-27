# XLAP-004 concept-adapter fixture (Ruby). Tests look records up by name, not
# by line. `User`, `Admin::Audit` and `Billing::Invoice` stand for constants
# epic 31 resolves; the test's resolver decides which are ActiveRecord models.
require 'json'

module Admin
  class Store < ApplicationRecord
    def load(id, *rest, limit: 10, **opts, &blk)
      row = User.find(id)
      User.touch_all
      Audit.create(id)
      Mailer.notify(id)
      row
    end

    def size=(value)
      @size = value
    end

    def self.build(items)
      items.map { |it| it.name }
    end
  end
end

def sync(items, handlers, name)
  for item in items
    save(item)
  end
  items.each do |entry|
    Helpers.save(entry, 's3cr3t-literal')
  end
  items.each_with_index { |entry, i| puts(i) }
  3.times { |n| puts(n) }
  items.each(&:save)
  items.each { |(k, v)| puts(k) }
  while items.length > 0
    items.pop
  end
  items.shift until items.empty?
  puts(name) unless name.nil?
  if items.length == 0
    return nil
  elsif items.length == 1
    return items[0]
  elsif items.length   ==   0
    return name
  end
  case name
  when 'a'
    nil
  when 'b', 'c'
    nil
  else
    nil
  end
  if next_one == next_one
    return name
  end
  total = 0
  total = total
  total, name = name, total
  total += items.length
  begin
    JSON.parse(name)
  rescue
    # s3cr3t-comment: deliberately ignored
  end
  begin
    Helpers.save(name)
  rescue StandardError, IOError => err
    log(err)
    raise ConversionError, 'could not save'
  end
  begin
    User.find(name)
  rescue ActiveRecord::RecordNotFound => e
    raise
  ensure
    begin
      cleanup
    rescue => ignored
      nil
    end
  end
  begin
    Helpers.save(name)
  rescue *RETRYABLE
    retry
  end
  value = Integer(name) rescue nil
  User.where(name: name).first
end

class Proxy
  def method_missing(name, *args)
    User.find(args.first)
  end

  def dispatch(target, verb)
    User.send(verb, target)
    User.public_send(:find, target)
  end

  define_method(:shortcut) do |id|
    User.find(id)
  end

  User.class_eval do
    def extra
      User.find(1)
    end
  end
end

handler = ->(x) { User.find(x) }
handler.call(1)
run_later(-> { User.touch_all })

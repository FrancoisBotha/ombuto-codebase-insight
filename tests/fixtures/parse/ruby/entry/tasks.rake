# Rake tasks golden fixture (RUBY-007, NFR-061).
NAMES = %w[daily weekly].freeze

desc "Build everything"
task build: %i[clean compile]

task :clean do
  rm_rf "pkg" if File.exist? "pkg"
end

task "compile", [:target] => :clean do |_t, args|
  puts args[:target]&.upcase
end

namespace :db do
  desc <<~DESC
    Migrate the database
  DESC
  task :migrate do
    attempts = 0
    begin
      Db.migrate
    rescue Timeout::Error
      retry if (attempts += 1) < 3
    end
  end

  namespace "seed" do
    task(:demo) { Db.seed :demo }
  end
end

RSpec::Core::RakeTask.new(:spec)
Rake::TestTask.new(:test) do |t|
  t.pattern = "test/**/*_test.rb"
end

# Dynamic task names are not literal, so they are not entry points.
NAMES.each { |n| task(n) { run n } }

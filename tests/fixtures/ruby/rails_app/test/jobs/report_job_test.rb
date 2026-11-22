require "test_helper"

class ReportJobTest < ActiveJob::TestCase
  test "mails the report" do
    assert_emails(1) { ReportJob.perform_now(users(:one).id) }
  end
end

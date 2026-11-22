// Safe counterpart for js-string-timer: functions and plain callbacks.
function poll(name, cb, scheduler) {
  setTimeout(() => refresh(name), 1000);
  setInterval(cb, 500);
  scheduler.setTimeout(`job_${name}`, 10);
}

function refresh(name) {
  return name;
}

module.exports = { poll };

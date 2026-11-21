// Test harness host page: frames the stored map like the Map tab does and
// records every message with whether it came from the frame.
const messages = [];
const frame = document.createElement('iframe');
frame.setAttribute('sandbox', 'allow-scripts');
frame.setAttribute('referrerpolicy', 'no-referrer');
frame.setAttribute('allow', '');
frame.src = 'codemap-frame://map/7';
window.addEventListener('message', (e) => {
  let data;
  try { data = JSON.parse(JSON.stringify(e.data)); } catch { data = String(e.data); }
  messages.push({ fromFrame: e.source === frame.contentWindow, origin: e.origin, data });
});
document.body.appendChild(frame);
setTimeout(() => window.harness.done(messages), 3000);

import https from 'node:https';
import { exec } from 'node:child_process';
https.get('https://startup.example'); // EGRESS
function run() {
  fetch('https://api.example'); // EGRESS
  https.request('https://other.example'); // EGRESS
  exec('curl https://download.example'); // EGRESS
  exec('echo hello');
  cache.get('https://not-network.example');
  client.request('https://not-network.example');
}
function local(fetch) { fetch('https://shadow.example'); }

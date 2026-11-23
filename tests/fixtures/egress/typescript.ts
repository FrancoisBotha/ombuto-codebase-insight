import { get as download } from 'https';
function run(): void {
  download('https://api.example'); // EGRESS
  new WebSocket('wss://socket.example'); // EGRESS
  cache.get('https://not-network.example');
}

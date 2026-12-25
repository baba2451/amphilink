// Simulated listeners on one computer: this measures the relay, not Wi-Fi or phones.
// Usage: node scripts/measure-relay.js [listeners] [seconds]
import { WebSocket } from 'ws';
import { createAmphiLink } from '../server.js';

const listeners = Number(process.argv[2] ?? 30);
const seconds = Number(process.argv[3] ?? 10);
const app = createAmphiLink({ address: '127.0.0.1' });
await new Promise((done) => app.server.listen(0, done));
const base = `ws://127.0.0.1:${app.server.address().port}`;
const open = (path) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(base + path);
    socket.on('open', () => resolve(socket));
    socket.on('error', reject);
  });

const teacher = await open('/ws/teacher');
teacher.send(JSON.stringify({ type: 'start' }));
const delays = [];
for (let i = 0; i < listeners; i++) {
  const socket = await open(`/ws/student?code=${app.code}`);
  socket.on('message', (data, isBinary) => {
    if (isBinary) delays.push(performance.now() - data.readDoubleLE(0));
  });
  socket.send(JSON.stringify({ type: 'listen', on: true }));
}
await new Promise((done) => setTimeout(done, 500));

const total = seconds * 10;
let sent = 0;
await new Promise((done) => {
  const timer = setInterval(() => {
    const frame = Buffer.alloc(1600);
    frame.writeDoubleLE(performance.now(), 0); // send time instead of audio
    teacher.send(frame);
    if (++sent === total) {
      clearInterval(timer);
      setTimeout(done, 1000);
    }
  }, 100);
});

delays.sort((a, b) => a - b);
const at = (q) => delays[Math.min(delays.length - 1, Math.floor(delays.length * q))].toFixed(1);
console.log(`${listeners} listeners, ${seconds} s: ${((100 * delays.length) / (total * listeners)).toFixed(1)}% of frames received, median ${at(0.5)} ms, 95% within ${at(0.95)} ms`);
process.exit(0);

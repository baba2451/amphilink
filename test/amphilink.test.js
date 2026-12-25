import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createAmphiLink, lanAddress } from '../server.js';
import { createResampler, decode, encode } from '../public/audio.js';

const CODE = '123456';

async function launch(t) {
  const app = createAmphiLink({ code: CODE, address: '127.0.0.1' });
  await new Promise((done) => app.server.listen(0, done));
  t.after(() => {
    app.closeSockets();
    app.server.close();
  });
  return app.server.address().port;
}

// Opens a socket and keeps everything it receives.
function open(port, path, { host = '127.0.0.1', ...options } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${host}:${port}${path}`, options);
    const texts = [];
    const audio = [];
    socket.on('message', (data, isBinary) => (isBinary ? audio.push(data[0]) : texts.push(JSON.parse(data))));
    const say = (message) => socket.send(JSON.stringify(message));
    socket.on('open', () => resolve({ socket, texts, audio, say }));
    socket.on('error', reject);
  });
}

async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.fail(`Timed out: ${label}`);
}

const frame = (value) => Buffer.alloc(1600, value);
const student = (port, code = CODE) => open(port, `/ws/student?code=${code}`);

test('mu-law keeps a voice-like signal close to the original', () => {
  const input = Float32Array.from({ length: 1600 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 16000));
  const output = decode(encode(input));
  const worst = Math.max(...input.map((v, i) => Math.abs(v - output[i])));
  assert.ok(worst < 0.02, `worst error ${worst}`);
});

test('the resampler produces 16 kHz from common microphone rates', () => {
  for (const rate of [16000, 44100, 48000]) {
    const resample = createResampler(rate);
    let total = 0;
    for (let i = 0; i < rate; i += 128) total += resample(new Float32Array(Math.min(128, rate - i)).fill(0.5)).length;
    assert.ok(Math.abs(total - 16000) <= 1, `${rate} Hz gave ${total}`);
  }
});

test('voice reaches only the students who chose to listen', async (t) => {
  const port = await launch(t);
  const teacher = await open(port, '/ws/teacher');
  const listener = await student(port);
  const reader = await student(port);
  listener.say({ type: 'listen', on: true });
  await until(() => teacher.texts.at(-1)?.listening === 1, 'listener counted');
  teacher.socket.send(frame(9)); // before the start: must be ignored
  teacher.say({ type: 'start' });
  for (let i = 1; i <= 5; i++) teacher.socket.send(frame(i));
  teacher.say({ type: 'note', text: 'fin' });
  await until(() => reader.texts.some((m) => m.type === 'note'), 'note');
  await until(() => listener.audio.length === 5, 'audio');
  assert.deepEqual(listener.audio, [1, 2, 3, 4, 5]);
  assert.equal(reader.audio.length, 0);
});

test('replay goes back 30 seconds, then live returns to the present', async (t) => {
  const port = await launch(t);
  const teacher = await open(port, '/ws/teacher');
  teacher.say({ type: 'start' });
  const s = await student(port);
  for (let i = 0; i < 400; i++) teacher.socket.send(frame(i % 200));
  teacher.say({ type: 'note', text: 'sent' });
  await until(() => s.texts.some((m) => m.type === 'note'), 'frames stored');
  s.say({ type: 'listen', on: true });
  s.say({ type: 'replay' });
  await until(() => s.texts.some((m) => m.type === 'delay'), 'delay');
  assert.equal(s.texts.find((m) => m.type === 'delay').seconds, 30);
  teacher.socket.send(frame(0)); // frame 400: the student hears frame 100
  await until(() => s.audio.length === 1, 'delayed frame');
  s.say({ type: 'live' });
  await until(() => s.texts.filter((m) => m.type === 'delay').length === 2, 'back to live');
  teacher.socket.send(frame(201));
  await until(() => s.audio.length === 2, 'live frame');
  assert.deepEqual(s.audio, [100, 201]);
});

test('stopping the lecture erases the audio buffer', async (t) => {
  const port = await launch(t);
  const teacher = await open(port, '/ws/teacher');
  const s = await student(port);
  teacher.say({ type: 'start' });
  for (let i = 0; i < 50; i++) teacher.socket.send(frame(1));
  teacher.say({ type: 'stop' });
  await until(() => s.texts.some((m) => m.type === 'status' && !m.live), 'stopped');
  s.say({ type: 'replay' });
  await until(() => s.texts.some((m) => m.type === 'delay'), 'delay');
  assert.equal(s.texts.at(-1).seconds, 0);
});

test('signals are counted by zone and limited per student', async (t) => {
  const port = await launch(t);
  const teacher = await open(port, '/ws/teacher');
  const s = await student(port);
  s.say({ type: 'signal', zone: 'roof' });
  s.say({ type: 'signal', zone: 'back' });
  s.say({ type: 'signal', zone: 'back' });
  s.say({ type: 'listen', on: true });
  await until(() => teacher.texts.at(-1)?.listening === 1, 'stats');
  assert.deepEqual(teacher.texts.at(-1).zones, { front: 0, middle: 0, back: 1, corridor: 0 });
});

test('a wrong code is refused and repeated guesses are blocked', async (t) => {
  const port = await launch(t);
  for (let i = 0; i < 10; i++) await assert.rejects(student(port, '000000'), /403/);
  await assert.rejects(student(port), /403/);
});

test('another website cannot open the teacher connection', async (t) => {
  const port = await launch(t);
  await assert.rejects(open(port, '/ws/teacher', { origin: 'http://example.com' }), /403/);
});

test('another device on the network cannot be the teacher', { skip: lanAddress() === '127.0.0.1' }, async (t) => {
  const port = await launch(t);
  const host = lanAddress();
  await assert.rejects(open(port, '/ws/teacher', { host }), /403/);
  assert.equal((await fetch(`http://${host}:${port}/session`)).status, 403);
  assert.equal((await fetch(`http://${host}:${port}/`)).status, 200);
});

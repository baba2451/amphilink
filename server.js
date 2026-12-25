import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const FRAME_BYTES = 1600; // 100 ms of 16 kHz mu-law audio
const FRAMES_PER_SECOND = 10;
const BUFFER_FRAMES = 60 * FRAMES_PER_SECOND; // audio kept in memory: 60 s
const REPLAY_FRAMES = 30 * FRAMES_PER_SECOND;
const MAX_NOTES = 100;
const MAX_PENDING_BYTES = 64 * 1024; // a slower phone skips frames
const SIGNAL_INTERVAL_MS = 10_000;
const SIGNAL_WINDOW_MS = 60_000;
const MAX_BAD_CODES = 10; // per address and per minute
const ZONES = ['front', 'middle', 'back', 'corridor'];

const PAGES = {
  '/': ['student.html', 'text/html'],
  '/teacher': ['teacher.html', 'text/html'],
  '/student.js': ['student.js', 'text/javascript'],
  '/teacher.js': ['teacher.js', 'text/javascript'],
  '/capture-worklet.js': ['capture-worklet.js', 'text/javascript'],
  '/audio.js': ['audio.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

export function lanAddress() {
  const all = Object.values(networkInterfaces()).flat();
  const found = all.filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
  return found.find((a) => a.startsWith('192.168.')) ?? found[0] ?? '127.0.0.1';
}

// The teacher role is only available on the computer that runs the server.
// Host and Origin are checked too, so another website opened on that computer
// cannot take control of the session.
function isTeacherRequest(req) {
  const address = req.socket.remoteAddress ?? '';
  const loopback = address === '::1' || address.replace('::ffff:', '').startsWith('127.');
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
  if (!loopback || !local.test(req.headers.host ?? '')) return false;
  const origin = req.headers.origin;
  return !origin || local.test(origin.replace(/^http:\/\//, ''));
}

export function createAmphiLink({ code = String(randomInt(100000, 1000000)), address = lanAddress() } = {}) {
  const students = new Map(); // socket -> { listening, delay, lastSignal }
  const badCodes = new Map(); // address -> timestamps
  let teacher = null;
  let live = false;
  let frames = [];
  let notes = [];
  let signals = [];

  const send = (socket, message) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  };
  const toStudents = (message) => {
    for (const socket of students.keys()) send(socket, message);
  };

  function sendStats() {
    const since = Date.now() - SIGNAL_WINDOW_MS;
    signals = signals.filter((s) => s.time > since);
    const zones = Object.fromEntries(ZONES.map((z) => [z, signals.filter((s) => s.zone === z).length]));
    const listening = [...students.values()].filter((s) => s.listening).length;
    send(teacher, { type: 'stats', connected: students.size, listening, zones });
  }

  function setLive(value) {
    live = value;
    frames = []; // nothing is kept from one session to the next
    for (const state of students.values()) state.delay = 0;
    toStudents({ type: 'status', live });
  }

  function relay(frame) {
    frames.push(frame);
    if (frames.length > BUFFER_FRAMES) frames.shift();
    for (const [socket, state] of students) {
      if (!state.listening || socket.bufferedAmount > MAX_PENDING_BYTES) continue;
      const delayed = frames[frames.length - 1 - state.delay];
      if (delayed) socket.send(delayed);
    }
  }

  function onTeacher(socket) {
    teacher?.close(4000, 'Replaced by a new teacher page');
    teacher = socket;
    socket.on('message', (data, isBinary) => {
      if (socket !== teacher) return;
      if (isBinary) {
        if (live && data.length === FRAME_BYTES) relay(data);
        return;
      }
      const message = parse(data);
      if (message?.type === 'start') setLive(true);
      if (message?.type === 'stop') setLive(false);
      if (message?.type === 'note' && typeof message.text === 'string') {
        const text = message.text.trim().slice(0, 500);
        if (!text) return;
        notes = [...notes, text].slice(-MAX_NOTES);
        toStudents({ type: 'note', text });
      }
    });
    socket.on('close', () => {
      if (socket !== teacher) return;
      teacher = null;
      setLive(false);
    });
    send(socket, { type: 'status', live });
    sendStats();
  }

  function onStudent(socket) {
    const state = { listening: false, delay: 0, lastSignal: 0 };
    students.set(socket, state);
    socket.on('message', (data, isBinary) => {
      const message = isBinary ? null : parse(data);
      if (message?.type === 'listen') {
        state.listening = message.on === true;
        state.delay = 0;
        sendStats();
      }
      if (message?.type === 'replay') {
        state.delay = Math.min(state.delay + REPLAY_FRAMES, Math.max(0, frames.length - 1));
        send(socket, { type: 'delay', seconds: state.delay / FRAMES_PER_SECOND });
      }
      if (message?.type === 'live') {
        state.delay = 0;
        send(socket, { type: 'delay', seconds: 0 });
      }
      if (message?.type === 'signal' && ZONES.includes(message.zone)) {
        const now = Date.now();
        if (now - state.lastSignal < SIGNAL_INTERVAL_MS) return;
        state.lastSignal = now;
        signals.push({ time: now, zone: message.zone });
        send(socket, { type: 'signal-received' });
        sendStats();
      }
    });
    socket.on('close', () => {
      students.delete(socket);
      sendStats();
    });
    send(socket, { type: 'welcome', live, notes });
    sendStats();
  }

  function codeAccepted(req, given) {
    const from = req.socket.remoteAddress;
    const recent = (badCodes.get(from) ?? []).filter((t) => t > Date.now() - 60_000);
    if (recent.length >= MAX_BAD_CODES) return false;
    if (given === code) return true;
    badCodes.set(from, [...recent, Date.now()]);
    return false;
  }

  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const reply = (status, type, body) => {
      res.writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
      res.end(body);
    };
    try {
      const teacherOnly = pathname === '/teacher' || pathname === '/session';
      if (teacherOnly && !isTeacherRequest(req)) return reply(403, 'text/plain', 'Teacher page: open it on the host computer.');
      if (pathname === '/session') {
        const url = `http://${address}:${server.address().port}/?code=${code}`;
        const qr = await QRCode.toString(url, { type: 'svg', margin: 1 });
        return reply(200, 'application/json', JSON.stringify({ code, url, qr }));
      }
      const page = PAGES[pathname];
      if (!page) return reply(404, 'text/plain', 'Not found');
      return reply(200, page[1], await readFile(new URL(`./public/${page[0]}`, import.meta.url)));
    } catch (error) {
      console.error(error);
      return reply(500, 'text/plain', 'Server error');
    }
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    let handler = null;
    if (pathname === '/ws/teacher' && isTeacherRequest(req)) handler = onTeacher;
    if (pathname === '/ws/student' && codeAccepted(req, searchParams.get('code'))) handler = onStudent;
    if (!handler) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate());
      handler(ws);
    });
  });

  const timer = setInterval(sendStats, 5000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return { server, code, address, closeSockets: () => sockets.clients.forEach((c) => c.terminate()) };
}

function parse(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const { server, code, address } = createAmphiLink({ address: process.env.LAN_ADDRESS });
  server.listen(port, () => {
    console.log(`Teacher page:  http://localhost:${port}/teacher`);
    console.log(`Student page:  http://${address}:${port}/?code=${code}`);
  });
}

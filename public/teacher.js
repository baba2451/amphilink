import { FRAME_SAMPLES, createResampler, encode } from './audio.js';

const $ = (id) => document.getElementById(id);
let socket;
let capture = null;

const session = await (await fetch('/session')).json();
$('code').textContent = session.code;
$('url').textContent = session.url;
$('qr').innerHTML = session.qr; // SVG made by our own server

function connect() {
  socket = new WebSocket(`ws://${location.host}/ws/teacher`);
  socket.onopen = () => {
    $('toggle').disabled = false;
    $('status').textContent = 'Prêt';
  };
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.type !== 'stats') return;
    $('connected').textContent = message.connected;
    $('listening').textContent = message.listening;
    for (const cell of document.querySelectorAll('[data-zone]')) {
      const count = message.zones[cell.dataset.zone];
      cell.textContent = count;
      cell.parentElement.classList.toggle('alert', count > 0);
    }
  };
  socket.onclose = (event) => {
    stop();
    $('toggle').disabled = true;
    if (event.code === 4000) {
      $('status').textContent = 'Une autre page professeur a pris le relais.';
      return;
    }
    $('status').textContent = 'Connexion perdue, nouvel essai…';
    setTimeout(connect, 2000);
  };
}

async function start() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
  });
  const context = new AudioContext();
  await context.audioWorklet.addModule('capture-worklet.js');
  const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
  const resample = createResampler(context.sampleRate);
  let pending = [];
  node.port.onmessage = ({ data }) => {
    pending.push(...resample(data));
    while (pending.length >= FRAME_SAMPLES) {
      const frame = pending.slice(0, FRAME_SAMPLES);
      pending = pending.slice(FRAME_SAMPLES);
      $('level').value = Math.max(...frame.map(Math.abs));
      if (socket.readyState === WebSocket.OPEN) socket.send(encode(frame));
    }
  };
  context.createMediaStreamSource(stream).connect(node);
  capture = { stream, context };
  socket.send(JSON.stringify({ type: 'start' }));
  $('toggle').textContent = 'Arrêter le cours';
  $('status').textContent = 'En direct';
}

function stop() {
  if (!capture) return;
  capture.stream.getTracks().forEach((track) => track.stop());
  capture.context.close();
  capture = null;
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'stop' }));
  $('level').value = 0;
  $('toggle').textContent = 'Démarrer le cours';
  $('status').textContent = 'Arrêté';
}

$('toggle').onclick = async () => {
  if (capture) return stop();
  $('toggle').disabled = true;
  try {
    await start();
  } catch (error) {
    $('status').textContent = `Micro inaccessible : ${error.message}`;
  }
  $('toggle').disabled = false;
};

$('note-form').onsubmit = (event) => {
  event.preventDefault();
  const text = $('note').value.trim();
  if (!text || socket.readyState !== WebSocket.OPEN) return;
  socket.send(JSON.stringify({ type: 'note', text }));
  $('note').value = '';
};

connect();

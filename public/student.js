import { SAMPLE_RATE, decode } from './audio.js';

const START_DELAY = 0.25; // seconds of audio kept ahead to absorb Wi-Fi jitter
const MAX_AHEAD = 1.5;
const $ = (id) => document.getElementById(id);

let socket;
let context = null;
let nextTime = 0;
let live = false;
let delay = 0;

const send = (message) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

function showStatus() {
  if (!live) $('status').textContent = 'Le cours n’est pas en direct';
  else $('status').textContent = delay ? `En différé de ${Math.round(delay)} s` : 'En direct';
  $('replay').disabled = !live || !context;
  $('live').disabled = !live || !context || !delay;
}

function addNote(text) {
  const item = document.createElement('li');
  item.textContent = text;
  $('notes').append(item);
}

function play(bytes) {
  if (!context) return;
  const samples = decode(bytes);
  const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  const now = context.currentTime;
  if (nextTime < now) nextTime = now + START_DELAY;
  if (nextTime > now + MAX_AHEAD) return;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start(nextTime);
  nextTime += buffer.duration;
}

function connect(code) {
  let joined = false;
  socket = new WebSocket(`ws://${location.host}/ws/student?code=${encodeURIComponent(code)}`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) return play(new Uint8Array(data));
    const message = JSON.parse(data);
    if (message.type === 'welcome') {
      joined = true;
      live = message.live;
      delay = 0;
      $('join').hidden = true;
      $('course').hidden = false;
      $('notes').replaceChildren();
      message.notes.forEach(addNote);
      if (context) send({ type: 'listen', on: true });
    }
    if (message.type === 'status') {
      live = message.live;
      delay = 0;
    }
    if (message.type === 'delay') delay = message.seconds;
    if (message.type === 'note') addNote(message.text);
    if (message.type === 'signal-received') $('feedback').textContent = 'Signal envoyé au professeur.';
    showStatus();
  };
  socket.onclose = () => {
    if (!joined && $('course').hidden) {
      $('status').textContent = 'Code refusé ou serveur absent. Vérifiez le code et le Wi-Fi.';
      return;
    }
    $('status').textContent = 'Connexion perdue, nouvel essai…';
    setTimeout(() => connect(code), 2000);
  };
}

$('join').onsubmit = (event) => {
  event.preventDefault();
  connect($('code').value);
};

$('listen').onclick = async () => {
  if (context) {
    context.close();
    context = null;
  } else {
    context = new AudioContext({ sampleRate: SAMPLE_RATE });
    nextTime = 0;
    await context.resume();
  }
  delay = 0;
  send({ type: 'listen', on: Boolean(context) });
  $('listen').textContent = context ? 'Arrêter l’écoute' : 'Écouter';
  $('listen').setAttribute('aria-pressed', String(Boolean(context)));
  showStatus();
};

$('replay').onclick = () => send({ type: 'replay' });
$('live').onclick = () => send({ type: 'live' });
$('zones').onclick = (event) => {
  const { zone } = event.target.dataset;
  if (!zone) return;
  $('feedback').textContent = 'Un signal toutes les 10 secondes au maximum.';
  send({ type: 'signal', zone });
};

const code = new URLSearchParams(location.search).get('code');
if (code) {
  $('code').value = code;
  connect(code);
}

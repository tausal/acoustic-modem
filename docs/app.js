import { BIT_RATE, MAX_BYTES, Receiver, STEP_RATE, encode, frameBits, modulate, toBits } from './modem.js?v=3';

const $ = id => document.getElementById(id);
const TEST = 'The quick brown fox jumps over 13 lazy dogs';
const LEAD = 0.3;                       // silence first, so the speaker is awake
const KEEP_SECONDS = 60;                // newest audio kept for Save recording
const PLOT_SECONDS = 4;

let ctx, playing, session, recording;

async function audio(mode) {
  // iPhones play quietly, or not at all when muted, without this hint.
  if (navigator.audioSession) navigator.audioSession.type = mode;
  ctx ??= new AudioContext();
  await ctx.resume();
  return ctx;
}

const utf8 = text => new TextEncoder().encode(text);
const duration = bytes => frameBits(bytes) / BIT_RATE;

function describe() {
  const n = utf8($('text').value).length;
  $('sendNote').textContent = n > MAX_BYTES
    ? `Too long: ${n} of ${MAX_BYTES} bytes`
    : n ? `${n} bytes, takes ${duration(n).toFixed(1)} s` : 'Type a message first';
  $('send').disabled = Boolean(playing) || !n || n > MAX_BYTES;
  $('test').disabled = Boolean(playing);
}

async function send(text) {
  try {
    const out = await audio(session ? 'play-and-record' : 'playback');
    const samples = modulate(utf8(text), out.sampleRate);
    const buffer = out.createBuffer(1, samples.length, out.sampleRate);
    buffer.copyToChannel(samples, 0);
    playing = out.createBufferSource();
    playing.buffer = buffer;
    playing.connect(out.destination);
    playing.onended = () => { playing = null; describe(); };
    playing.start(out.currentTime + LEAD);
    describe();
    $('sendNote').textContent = `Sending for ${buffer.duration.toFixed(1)} s…`;
  } catch (e) {
    playing = null;
    describe();
    $('sendNote').textContent = `Couldn't play: ${e.message}`;
  }
}

async function listen() {
  $('listen').disabled = true;
  let stream;
  try {
    if (!navigator.mediaDevices) throw new Error('the microphone needs an https:// address');
    const input = await audio('play-and-record');
    // Phone voice processing treats a steady tone as noise and removes it.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    await input.audioWorklet.addModule('recorder.js');
    const source = input.createMediaStreamSource(stream);
    const recorder = new AudioWorkletNode(input, 'recorder');
    const mute = input.createGain();    // keeps the recorder running, silently
    mute.gain.value = 0;
    source.connect(recorder).connect(mute).connect(input.destination);

    recording = { rate: input.sampleRate, chunks: [], samples: 0 };
    const receiver = new Receiver(input.sampleRate, show, () => status('Message starting…'), showDamaged);
    recorder.port.onmessage = ({ data }) => {
      receiver.push(data);
      recording.chunks.push(data);
      recording.samples += data.length;
      while (recording.samples - recording.chunks[0].length > KEEP_SECONDS * recording.rate) {
        recording.samples -= recording.chunks.shift().length;
      }
    };
    session = { stream, source, recorder, mute, receiver };
    stream.getAudioTracks()[0].onended = stop;
    navigator.wakeLock?.request('screen').then(l => { if (session) session.lock = l; else l.release(); }, () => {});

    const set = stream.getAudioTracks()[0].getSettings();
    const on = [['echoCancellation', 'echo cancellation'], ['noiseSuppression', 'noise suppression'],
      ['autoGainControl', 'automatic volume']].filter(([k]) => set[k]).map(([, name]) => name);
    $('mic').textContent = on.length ? `This phone kept these on, which may hurt reception: ${on.join(', ')}.` : '';
    $('listen').textContent = 'Stop listening';
    $('save').disabled = false;
    status('Listening…');
    requestAnimationFrame(draw);
  } catch (e) {
    stream?.getTracks().forEach(t => t.stop());
    status(e.name === 'NotAllowedError' ? 'Microphone access was refused. Allow it in the browser settings.'
      : `Couldn't listen: ${e.message}`);
  }
  $('listen').disabled = false;
}

function stop() {
  if (!session) return;
  session.stream.getTracks().forEach(t => t.stop());
  for (const node of [session.source, session.recorder, session.mute]) node.disconnect();
  session.lock?.release();
  session = null;
  $('listen').textContent = 'Listen';
  status('Stopped.');
}

const status = text => { $('state').textContent = text; };

function show(message) {
  const n = message.fixed;
  addToLog(new TextDecoder().decode(message.bytes), n ? `repaired ${n} byte${n > 1 ? 's' : ''}` : 'no errors', message);
  status('Message received. Still listening…');
}

function showDamaged(message) {
  addToLog('Message too damaged to read. Ask for it again.', `can't be repaired${compare(message.raw)}`, message);
  status('Damaged message. Still listening…');
}

function addToLog(text, result, { match, one, zero }) {
  const item = document.createElement('li'), body = document.createElement('p'), info = document.createElement('p');
  body.textContent = text;
  info.className = 'note';
  info.style.fontSize = '14px';
  info.textContent = `${new Date().toLocaleTimeString()} · ${result} · pattern match ${Math.round(match * 100)}%`
    + ` · level ${one.toPrecision(2)} for 1s, ${zero.toPrecision(2)} for 0s`;
  item.append(body, info);
  $('log').prepend(item);
}

// If the damaged bytes look like the test message, count the wrong bits.
function compare(raw) {
  const want = toBits(encode(utf8(TEST))), got = toBits(raw);
  const wrong = want.filter((bit, i) => bit !== got[i]).length;
  return wrong < want.length * 0.35 ? `, test message with ${wrong} of ${want.length} bits wrong` : '';
}

function draw() {
  if (!session) return;
  const canvas = $('plot'), g = canvas.getContext('2d'), scale = devicePixelRatio || 1;
  const w = canvas.width = canvas.clientWidth * scale, h = canvas.height = canvas.clientHeight * scale;
  const levels = session.receiver.levels.slice(-PLOT_SECONDS * STEP_RATE);
  const top = Math.max(1e-4, ...levels) * 1.1, y = v => h - 2 - (h - 4) * v / top;
  g.strokeStyle = getComputedStyle(canvas).color;
  g.lineWidth = 1.5 * scale;
  g.beginPath();
  levels.forEach((v, i) => g.lineTo(i / (PLOT_SECONDS * STEP_RATE) * w, y(v)));
  g.stroke();
  requestAnimationFrame(draw);
}

function save() {
  const view = new DataView(new ArrayBuffer(44 + recording.samples * 2));
  const word = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF'); view.setUint32(4, 36 + recording.samples * 2, true); word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, recording.rate, true); view.setUint32(28, recording.rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  word(36, 'data'); view.setUint32(40, recording.samples * 2, true);
  let at = 44;
  for (const chunk of recording.chunks) for (const x of chunk) {
    view.setInt16(at, Math.max(-1, Math.min(1, x)) * 32767, true);
    at += 2;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([view], { type: 'audio/wav' }));
  link.download = `modem-${Date.now()}.wav`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

$('text').oninput = describe;
$('send').onclick = () => send($('text').value);
$('test').onclick = () => send(TEST);
$('listen').onclick = () => (session ? stop() : listen());
$('save').onclick = save;
describe();

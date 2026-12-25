// Audio helpers shared by the teacher page, the student page and the tests.
// Speech is sent as 16 kHz mu-law: one byte per sample, 128 kbit/s.
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 1600; // 100 ms

const BIAS = 0x84;
const CLIP = 32635;

export function encodeSample(value) {
  let s = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  s = Math.min(s, CLIP) + BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function decodeSample(byte) {
  const u = ~byte & 0xff;
  const exponent = (u >> 4) & 7;
  const magnitude = ((((u & 0x0f) << 3) + BIAS) << exponent) - BIAS;
  return (u & 0x80 ? -magnitude : magnitude) / 32768;
}

export const encode = (samples) => Uint8Array.from(samples, encodeSample);
export const decode = (bytes) => Float32Array.from(bytes, decodeSample);

// Converts microphone samples to 16 kHz by averaging the input samples that
// fall in each output step. It keeps its position between calls.
export function createResampler(inputRate, outputRate = SAMPLE_RATE) {
  const step = inputRate / outputRate;
  let sum = 0;
  let count = 0;
  let position = 0;
  return (input) => {
    const out = [];
    for (const sample of input) {
      sum += sample;
      count++;
      position++;
      if (position >= step) {
        out.push(sum / count);
        position -= step;
        sum = 0;
        count = 0;
      }
    }
    return out;
  };
}

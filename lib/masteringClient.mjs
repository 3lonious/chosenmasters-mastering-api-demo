import axios from "axios";

export const CLASSIC = "classic";
export const CHOSEN = "chosen-master";
export const MIX = "chosen-mix";
export const stemRoles = {
  auto: "Auto detect", kick: "Kick", snare: "Snare", clap: "Clap / Rim", drums: "Drum bus",
  hats: "Hi-hats", cymbals: "Cymbals / Overheads", toms: "Toms", percussion: "Percussion",
  bass: "Bass", sub: "Sub / 808", vocal: "Lead vocal", backing: "Backing vocals", music: "Music",
  synth: "Synth / Lead", keys: "Piano / Keys", pad: "Pad / Atmosphere", guitar: "Electric guitar",
  acoustic: "Acoustic guitar", strings: "Strings", brass: "Brass", wind: "Woodwinds", fx: "FX / Returns",
};
const singleWav = engine => engine === CHOSEN || engine === MIX;
export const modes = { process: "Modern", warm: "Warm", lite: "Lite" };
const mime = {
  wav: "audio/wav", wave: "audio/wav", aif: "audio/aiff", aiff: "audio/aiff",
  mp3: "audio/mpeg", flac: "audio/flac", ogg: "audio/ogg", m4a: "audio/mp4",
};
export const extensions = Object.keys(mime).map(ext => "." + ext);
const suffix = file => file.name.split(".").pop().toLowerCase();

export async function capabilities(signal) {
  const response = await fetch("/api/mastering", { method: "HEAD", cache: "no-store", signal });
  const engines = (response.headers.get("X-Mastering-Engines") || "").split(",").map(s => s.trim());
  return {
    // Legacy demo proxies may lack HEAD. Classic still works on those servers.
    configured: response.headers.get("X-Mastering-Configured") !== "false",
    native: response.ok && engines.includes(CHOSEN),
    mix: response.ok && engines.includes(MIX),
  };
}

export function fileProblem(file, engine) {
  if (!file) return "";
  if (!file.size) return "This file is empty. Choose a track with audio.";
  if (file.size > 500 * 1024 * 1024) return "Choose a file under 500 MiB.";
  if (!extensions.includes("." + suffix(file))) return "Choose a supported audio file.";
  if (engine === MIX && mime[suffix(file)] !== "audio/wav") return "Choose WAV files for every stem.";
  if (engine === CHOSEN && mime[suffix(file)] !== "audio/wav") {
    return "Chosen Master needs a WAV. Choose a WAV or switch to Classic.";
  }
  return "";
}

// Check just the chunk headers before requesting a billable WAV job. Avoid
// reading hundreds of megabytes into memory to discover a bad sample format.
export async function checkWav(file, signal) {
  const invalid = () => new Error("Choose a valid mono or stereo WAV, 22.05–192 kHz, 16/24/32-bit PCM or 32-bit float.");
  const read = async (at, length) => {
    signal?.throwIfAborted();
    if (at + length > file.size) throw invalid();
    return new DataView(await file.slice(at, at + length).arrayBuffer());
  };
  const head = await read(0, 12);
  const end = 8 + head.getUint32(4, true);
  if (head.getUint32(0) !== 0x52494646 || head.getUint32(8) !== 0x57415645 || end > file.size) throw invalid();
  let offset = 12, stride = 0, rate, audio;
  for (let i = 0; i < 4096; i++) {
    if (offset + 8 > end) {
      if (audio) return audio;
      throw invalid();
    }
    const chunk = await read(offset, 8);
    const id = chunk.getUint32(0), length = chunk.getUint32(4, true);
    offset += 8;
    if (offset + length > end) throw invalid();
    if (id === 0x666d7420) { // fmt
      if (stride || length < 16) throw invalid();
      const fmt = await read(offset, Math.min(length, 40));
      let codec = fmt.getUint16(0, true);
      if (codec === 0xfffe && length >= 40 && fmt.getUint32(28) === 0x00001000 &&
          fmt.getUint32(32) === 0x800000aa && fmt.getUint32(36) === 0x00389b71) {
        codec = fmt.getUint32(24, true);
      }
      const channels = fmt.getUint16(2, true), bits = fmt.getUint16(14, true);
      rate = fmt.getUint32(4, true);
      stride = fmt.getUint16(12, true);
      if (![1, 2].includes(channels) || rate < 22050 || rate > 192000 || stride !== channels * bits / 8 ||
          !((codec === 1 && [16, 24, 32].includes(bits)) || (codec === 3 && bits === 32))) throw invalid();
    } else if (id === 0x64617461) { // data
      if (!stride || !length || length % stride || audio) throw invalid();
      audio = { rate, frames: length / stride, offset };
    }
    offset += length + length % 2;
  }
  throw invalid();
}

const errors = {
  engine_unavailable: "The selected engine is unavailable. Check the API connection or choose Classic.",
  quote_required: "The files, settings or price changed. Request a fresh quote to continue.",
  invalid_audio: "The engine could not read this audio. Check the source file before trying again.",
  processing_failed: "Processing failed. Check the job and credit balance in your account.",
  insufficient_credits: "Insufficient API credits for this engine.",
  invalid_api_key: "The API rejected the key. Check CM_API_KEY on the server.",
  submission_unconfirmed: "The API did not confirm submission. Check your account before starting another master.",
  unexpected_engine: "The API returned a different engine. Check the job before submitting again.",
};

async function request(path, signal, body, headers) {
  const response = await fetch(path, {
    cache: "no-store", signal,
    ...(body && { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.error || data.success === false || data.status === "failed") {
    const reason = data?.code || data?.error;
    const fallback = response.status === 429 ? "API request limit reached. Check your usage before resuming." :
      (typeof data?.error === "string" && data.error) || "The API could not complete this request.";
    throw Object.assign(new Error(errors[reason] || fallback), {
      status: response.status, jobId: data?.jobId, code: reason,
      terminal: response.ok && Boolean(data?.error || data?.status === "failed"),
      billing: data?.billing, balance: data?.credits?.credits,
    });
  }
  return data;
}

async function uploadFile(file, fileType, selection, signal, put, progress) {
  const signed = await request("/api/upload-url", signal, { fileName: file.name, fileType, ...selection });
  if (selection.engine && signed.engine !== selection.engine) throw new Error(errors.engine_unavailable);
  const { uploadUrl, s3Key } = signed;
  if (!uploadUrl || !s3Key) throw new Error("The upload service returned an incomplete link.");
  signal.throwIfAborted();
  progress(0);
  try {
    await put(uploadUrl, file, {
      headers: signed.headers || { "Content-Type": fileType },
      signal,
      onUploadProgress: ({ loaded, total }) => {
        if (!signal.aborted) progress(Math.min(1, loaded / (total || file.size)));
      },
    });
  } catch {
    throw new Error("The upload failed. Check the connection and upload permissions.");
  }
  signal.throwIfAborted();
  return s3Key;
}

async function submit(body, signal) {
  signal.throwIfAborted();
  const key = globalThis.crypto?.randomUUID?.() || Date.now() + "-" + Math.random();
  return request("/api/mastering", signal, body, { "Idempotency-Key": key }).catch(error => {
    if (!error.status) throw new Error(errors.submission_unconfirmed);
    throw error;
  });
}

export async function startJob({ file, title, mode, engine }, signal, update, put = axios.put) {
  const problem = fileProblem(file, engine);
  if (problem || !file) throw new Error(problem || "Choose a track first.");
  if (![CLASSIC, CHOSEN].includes(engine)) throw new Error("Select a mastering engine.");
  const native = engine === CHOSEN;
  if (native) await checkWav(file, signal);
  const ext = suffix(file);
  const fileType = mime[ext];
  // Preserve the original payload for older APIs and opt in twice for native.
  const selection = native ? { engine: CHOSEN } : {};
  const s3Key = await uploadFile(file, fileType, selection, signal, put, fraction =>
    update({ phase: "uploading", percent: Math.round(100 * fraction) }));
  update({ phase: "submitting", percent: 100 });
  const sizeMB = Number((file.size / 1048576).toFixed(2));
  const job = await submit({
    s3Key, key: s3Key, mode: native ? "process" : mode, ...selection,
    title: title.trim() || file.name.replace(/\.[^.]+$/, ""), ext, contentType: fileType,
    sizeBytes: file.size, size: sizeMB, sizeMB,
  }, signal);
  if (native && (job.engine !== CHOSEN || !job.jobId)) {
    throw Object.assign(new Error(errors.unexpected_engine), { jobId: job.jobId });
  }
  return { jobId: job.jobId, s3Key, engine, mode: native ? "process" : mode, balance: job.credits?.credits };
}

export function stemProblem(stems) {
  if (stems.length > 12) return "Choose up to 12 WAV stems.";
  for (const { file } of stems) {
    const issue = fileProblem(file, MIX);
    if (issue) return file.name + " · " + issue;
  }
  if (stems.reduce((n, s) => n + s.file.size, 0) > 500 * 1048576) return "Keep the combined upload under 500 MiB.";
  return "";
}

function validateQuote(quote) {
  if (quote?.engine !== MIX || typeof quote.quoteId !== "string" || !quote.quoteId ||
      !Number.isSafeInteger(quote.maxCredits) || quote.maxCredits < 1 ||
      !Number.isSafeInteger(quote.benchmarkMs) || quote.benchmarkMs < 1 ||
      !Number.isFinite(quote.benchmarkCredits) || quote.benchmarkCredits <= 0) {
    throw new Error("The API did not confirm the mix price. No job was submitted.");
  }
}

// A quote is a separate, non-billable action. Reuse only completed uploads
// from the same File objects when the user adjusts a control and requotes.
export async function quoteMix({ stems, amountPercent }, signal, update, uploads = new WeakMap(), put = axios.put) {
  const problem = stemProblem(stems);
  if (problem || stems.length < 2) throw new Error(problem || "Choose at least two aligned WAV stems.");
  const info = await Promise.all(stems.map(stem => checkWav(stem.file, signal)));
  if (info.some(track => track.rate !== info[0].rate)) throw new Error("Export all stems at the same sample rate.");
  if (info.some(track => track.offset > 65536)) throw new Error("Remove large metadata chunks before the WAV audio.");
  if (info.some(track => track.frames > 20000000) || info.reduce((sum, t) => sum + t.frames, 0) > 80000000) {
    throw new Error("Limit each stem to 20 million frames and the whole mix to 80 million frames.");
  }
  const total = stems.reduce((sum, stem) => sum + stem.file.size, 0);
  let sent = 0;
  const prepared = [];
  for (const { file, role, gainTrimDb, pan } of stems) {
    signal.throwIfAborted();
    if (!uploads.has(file)) {
      const key = await uploadFile(file, "audio/wav", { engine: MIX }, signal, put, fraction =>
        update({ phase: "uploading", percent: Math.round(100 * (sent + file.size * fraction) / total) }));
      uploads.set(file, key);
    }
    prepared.push({ s3Key: uploads.get(file), role, gainTrimDb, pan });
    sent += file.size;
  }
  signal.throwIfAborted();
  update({ phase: "quoting", percent: 100 });
  const payload = { engine: MIX, stems: prepared, sidechain: { amountPercent } };
  const quote = await request("/api/mastering/quote", signal, payload);
  validateQuote(quote);
  const { quoteId, maxCredits, benchmarkMs, benchmarkCredits } = quote;
  return { engine: MIX, quoteId, maxCredits, benchmarkMs, benchmarkCredits, payload, balance: quote.credits?.credits };
}

export async function submitMix(quote, title, signal) {
  validateQuote(quote);
  const { payload, quoteId, maxCredits } = quote;
  if (payload?.engine !== MIX) throw new Error("Request a new mix quote.");
  const job = await submit({ ...payload, quoteId, maxCredits, title: title.trim() || "Untitled mix" }, signal);
  if (job.engine !== MIX || !job.jobId) {
    throw Object.assign(new Error(errors.unexpected_engine), { jobId: job.jobId });
  }
  return { engine: MIX, jobId: job.jobId, balance: job.credits?.credits, billing: job.billing };
}

function validUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url) && !/[{}]|%7[bBdD]/.test(url);
}

export function playableLevels(data, engine) {
  if (singleWav(engine) && data.engine !== engine) throw new Error(errors.unexpected_engine);
  const list = data.intensities || [];
  const levels = list.filter(item => item?.available && validUrl(item.url) &&
    Number.isInteger(item.level) && item.level >= 1 && item.level <= (singleWav(engine) ? 1 : 5));
  if (!levels.length && data.mastered && validUrl(data.url)) {
    levels.push({ level: 1, url: data.url, available: true });
  }
  return levels.sort((a, b) => a.level - b.level);
}

export function downloadOptions(entry, engine) {
  if (!entry) return [];
  if (singleWav(engine)) return [{ format: "WAV", url: entry.url }];
  const { url } = entry;
  const ext = url.split(/[?#]/)[0].split(".").pop().toUpperCase();
  const choices = [{ format: ext.length <= 4 ? ext : "Audio", url }];
  // The Classic gateway publishes matching WAVs beside its public MP3s.
  // Do not rewrite the path of a signed URL.
  const wav = entry.wavUrl || (/\.mp3$/i.test(url) && url.replace(/\.mp3$/i, ".wav"));
  if (validUrl(wav) && wav !== url) choices.push({ format: "WAV", url: wav });
  return choices;
}

export async function probeClassic(job, signal) {
  if (job.engine !== CLASSIC || !job.s3Key) throw new Error("Only Classic has alternate delivery paths.");
  const data = await request("/api/cf-probe?key=" + encodeURIComponent(job.s3Key) + "&ext=mp3,wav,m4a,flac", signal);
  const levels = new Map();
  for (const url of data.urls || []) {
    if (!validUrl(url)) continue;
    let path;
    try { path = decodeURIComponent(new URL(url).pathname); } catch { continue; }
    if (path.endsWith("/" + job.s3Key)) continue;
    const level = Number(path.match(/(?:\/|_)v([1-5])\./i)?.[1] || 1);
    const current = levels.get(level);
    if (!current || /\.mp3$/i.test(path)) levels.set(level, { level, url });
  }
  return [...levels.values()].sort((a, b) => a.level - b.level);
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

// A single cancellable poller owns the job. Refreshes repeat only GET requests.
// The API reserves credits on POST, so a slow response must never resubmit.
export async function followJob(job, signal, publish, wait = pause) {
  const path = "/api/mastering/" + encodeURIComponent(job.jobId);
  const native = singleWav(job.engine);
  let firstPlayable = 0, attempts = 0, failures = 0, statusOnly = false;
  const deadline = Date.now() + 21 * 60 * 1000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let levels, pending, data;
    try {
      if (!job.jobId) {
        levels = await probeClassic(job, signal);
        pending = !levels.length;
      } else {
        // Chosen Master returns one WAV on the status route. Classic audio
        // reports all available intensities, including partial results.
        if (native || !firstPlayable) {
          data = await request(path, signal);
          levels = playableLevels(data, job.engine);
        }
        if (!native && !statusOnly && (firstPlayable || data.mastered || attempts % 3 === 0)) {
          try {
            const audio = await request(path + "/audio?intensity=all", signal);
            const found = playableLevels(audio, job.engine);
            if (found.length || !levels?.length) levels = found;
            const requested = audio.requestedLevels?.length ? audio.requestedLevels : [1, 2, 3, 4, 5];
            pending = requested.some(level => !levels.some(item => item.level === level));
          } catch (error) {
            // Original integrations may expose only the status URL.
            if (signal.aborted || error.terminal) throw error;
            if (firstPlayable) return;
            if ([404, 405].includes(error.status)) statusOnly = true;
            else if (!levels?.length) throw error;
          }
        }
      }
      failures = 0;
      if (levels?.length) {
        signal.throwIfAborted();
        if (!firstPlayable) firstPlayable = Date.now();
        publish(levels, data);
        if (!pending || Date.now() - firstPlayable >= 30000) return;
      }
    } catch (error) {
      if (signal.aborted || error.terminal || (error.status && error.status < 500) || ++failures >= 3) throw error;
    }
    attempts++;
    await wait(Math.min(3000 + Math.floor(attempts / 5) * 2000, 30000), signal);
  }
  throw new Error("The job is taking longer than expected. Resume checking to retrieve it.");
}

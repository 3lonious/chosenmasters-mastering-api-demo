import assert from "node:assert/strict";
import { File } from "node:buffer";
import { beforeEach, test } from "node:test";
import {
  CHOSEN, CLASSIC, MIX, quoteMix, submitMix, stemProblem, stemRoles, capabilities, checkWav, downloadOptions, fileProblem,
  followJob, playableLevels, probeClassic, startJob,
} from "../lib/masteringClient.mjs";

const cdn = "https://cdn.example/";
const source = "tenant/song/mix.wav";
const signed = { s3Key: source, uploadUrl: "https://storage.example/put", headers: { "Content-Type": "audio/wav", "x-test": "signed" } };
const sourceJob = { jobId: "job/one", s3Key: source, engine: CLASSIC };
const nativeJob = { ...sourceJob, engine: CHOSEN };
const level = n => ({ level: n, url: cdn + "processed_mix_v" + n + ".mp3", available: true });
const statusPath = "/api/mastering/job%2Fone";
const audioPath = statusPath + "/audio?intensity=all";
const noWait = async () => {};
const noop = () => {};

let controller, signal, calls, replies;
beforeEach(t => {
  controller = new AbortController();
  signal = controller.signal;
  calls = [];
  replies = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push({ path, ...options });
    const reply = replies.shift();
    assert.ok(reply, "Unexpected fetch " + path);
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
});

function chunk(name, data) {
  const header = Buffer.alloc(8);
  header.write(name);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

// Small real RIFF headers, including an odd-size padded metadata chunk.
function wav({ codec = 1, channels = 2, rate = 48000, bits = 24, extensible = false,
  stride = channels * bits / 8, samples = stride * 2, duplicate = false, truncate = false } = {}) {
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : codec, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * stride, 8);
  fmt.writeUInt16LE(stride, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensible) {
    fmt.writeUInt16LE(22, 16);
    fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt32LE(codec, 24);
    Buffer.from("00001000800000aa00389b71", "hex").copy(fmt, 28);
  }
  const data = chunk("data", Buffer.alloc(samples));
  const riff = chunk("RIFF", Buffer.concat([
    Buffer.from("WAVE"), chunk("JUNK", Buffer.from([1])), chunk("fmt ", fmt), data,
    ...(duplicate ? [data] : []),
  ]));
  return new File([truncate ? riff.subarray(0, -1) : riff], "Mix.WAV");
}

test("WAV validation accepts PCM and float formats supported by the worker", async () => {
  for (const params of [
    { channels: 1, rate: 22050, bits: 16 }, { rate: 192000, bits: 24 },
    { bits: 32 }, { bits: 32, codec: 3 }, { channels: 1, bits: 24, extensible: true, samples: 3 },
    { codec: 3, bits: 32, extensible: true },
  ]) await checkWav(wav(params), signal);
  assert.equal(calls.length, 0);
});

test("Bad files fail before signing, PUT or a billable submission", async () => {
  const invalid = [
    null, new File([], "empty.wav"), new File(["not audio"], "mix.wav"),
    new File(["mp3"], "mix.mp3"), { name: "big.wav", size: 500 * 1048576 + 1 },
    ...[{ channels: 3 }, { rate: 22049 }, { rate: 192001 }, { bits: 8 }, { codec: 3 },
      { codec: 7, extensible: true }, { stride: 2 }, { samples: 0 }, { samples: 3 },
      { duplicate: true }, { truncate: true }].map(wav),
  ];
  const uploads = [];
  for (const file of invalid) {
    await assert.rejects(startJob({ file, engine: CHOSEN, title: "" }, signal, noop, url => uploads.push(url)), /choose|file|wav/i);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(uploads, []);
});

test("Old APIs and missing keys leave Chosen Master disabled", async () => {
  replies.push(
    new Response(null, { status: 405 }),
    new Response(null, { headers: { "X-Mastering-Configured": "false", "X-Mastering-Engines": "classic" } }),
    new Response(null, { headers: { "X-Mastering-Engines": "classic, chosen-master" } }),
  );
  assert.deepEqual(await capabilities(signal), { configured: true, native: false, mix: false });
  assert.deepEqual(await capabilities(signal), { configured: false, native: false, mix: false });
  assert.deepEqual(await capabilities(signal), { configured: true, native: true, mix: false });
  assert.ok(calls.every(c => c.method === "HEAD" && c.path === "/api/mastering" && c.cache === "no-store"));
});

test("Classic keeps the original payload aliases, modes and extension fallback", async () => {
  const file = new File([new Uint8Array(1048576)], "Final.mix.MP3", { type: "" });
  assert.equal(fileProblem(file, CLASSIC), "");
  for (const mode of ["process", "warm", "lite"]) {
    replies.push({ s3Key: source, uploadUrl: signed.uploadUrl }, Response.json({ success: true }, { status: 202 }));
    const job = await startJob({ file, title: "", mode, engine: CLASSIC }, signal, noop, async (url, data, opts) => {
      assert.equal(url, signed.uploadUrl);
      assert.equal(data, file);
      assert.equal(opts.headers["Content-Type"], "audio/mpeg");
    });
    assert.equal(job.engine, CLASSIC);
    assert.equal(job.s3Key, source);
    assert.equal(job.jobId, undefined); // The original demo can rely on CloudFront alone.
    assert.deepEqual(JSON.parse(calls.at(-2).body), { fileName: file.name, fileType: "audio/mpeg" });
    assert.deepEqual(JSON.parse(calls.at(-1).body), {
      s3Key: source, key: source, mode, title: "Final.mix", ext: "mp3", contentType: "audio/mpeg",
      sizeBytes: file.size, size: 1, sizeMB: 1,
    });
  }
});

test("Chosen Master opts in twice and respects signed headers, progress and idempotency", async () => {
  const file = wav();
  const updates = [];
  replies.push({ ...signed, engine: CHOSEN },
    Response.json({ engine: CHOSEN, jobId: "new", credits: { credits: 0 } }, { status: 202 }));
  const job = await startJob({ file, title: "  Mix  ", mode: "warm", engine: CHOSEN }, signal, data => updates.push(data),
    async (url, data, opts) => {
      assert.equal(calls.length, 1);
      assert.equal(url, signed.uploadUrl);
      assert.equal(data, file);
      assert.deepEqual(opts.headers, signed.headers);
      assert.equal(opts.signal, signal);
      opts.onUploadProgress({ loaded: file.size / 2 });
    });
  assert.deepEqual(calls.map(c => [c.method, c.path]), [["POST", "/api/upload-url"], ["POST", "/api/mastering"]]);
  assert.ok(calls.every(c => JSON.parse(c.body).engine === CHOSEN && c.signal === signal));
  assert.ok(calls[1].headers["Idempotency-Key"]);
  assert.equal(JSON.parse(calls[1].body).mode, "process");
  assert.equal(JSON.parse(calls[1].body).title, "Mix");
  assert.deepEqual(job, { engine: CHOSEN, jobId: "new", mode: "process", s3Key: source, balance: 0 });
  assert.deepEqual(updates.map(item => item.percent), [0, 50, 100]);
});

test("An old upload response, a failed PUT or cancellation cannot submit", async () => {
  const selection = { file: wav(), title: "", engine: CHOSEN };
  replies.push(signed, { ...signed, engine: CHOSEN }, { ...signed, engine: CHOSEN });
  let uploads = 0;
  await assert.rejects(startJob(selection, signal, noop, () => uploads++), /unavailable/);
  assert.equal(uploads, 0);
  await assert.rejects(startJob(selection, signal, noop, async () => { throw new Error("offline"); }), /upload failed/);
  await assert.rejects(startJob(selection, signal, noop, () => controller.abort()), { name: "AbortError" });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.path === "/api/upload-url"));
});

test("An ambiguous submission or mismatched engine is never automatically retried", async () => {
  const selection = { file: wav(), title: "", engine: CHOSEN };
  replies.push({ ...signed, engine: CHOSEN }, new Error("offline"),
    { ...signed, engine: CHOSEN }, { jobId: "inspect", engine: CLASSIC });
  await assert.rejects(startJob(selection, signal, noop, noWait), /before starting another master/);
  await assert.rejects(startJob(selection, signal, noop, noWait), { jobId: "inspect" });
  assert.equal(calls.filter(call => call.path === "/api/mastering").length, 2);
});

test("Native status ignores speculative URLs until the WAV is ready", async () => {
  const url = cdn + "chosen-master/job.wav";
  replies.push({ engine: CHOSEN, mastered: false, url }, { engine: CHOSEN, mastered: true, url });
  const published = [];
  await followJob(nativeJob, signal, levels => published.push(levels), noWait);
  assert.deepEqual(published, [[{ level: 1, available: true, url }]]);
  assert.ok(calls.every(c => c.path === statusPath && !c.body && c.signal === signal));
  assert.throws(() => playableLevels({ engine: CLASSIC, mastered: true, url }, CHOSEN), /different engine/);
  await assert.rejects(probeClassic(nativeJob, signal), /Classic/);
  assert.equal(calls.length, 2);
});

test("Classic publishes partial levels, then all requested levels in numeric order", async () => {
  const requestedLevels = [1, 2, 3];
  replies.push({ mastered: false }, { requestedLevels, intensities: [level(2), { ...level(1), available: false }] },
    { requestedLevels, intensities: [level(3), level(1), level(2)] });
  const published = [];
  await followJob(sourceJob, signal, levels => published.push(levels), noWait);
  assert.deepEqual(published, [[level(2)], [level(1), level(2), level(3)]]);
  assert.deepEqual(calls.map(c => c.path), [statusPath, audioPath, audioPath]);
});

test("Classic status remains playable if the optional intensity endpoint is absent or offline", async () => {
  const ready = { mastered: true, url: level(1).url };
  // Initial status is still processing when the optional lookup returns 404.
  replies.push({ mastered: false }, new Response(null, { status: 404 }), ready);
  const published = [];
  await followJob(sourceJob, signal, levels => published.push(levels), noWait);
  assert.deepEqual(calls.map(c => c.path), [statusPath, audioPath, statusPath]);
  for (const failure of [new Response(null, { status: 405 }), new Error("offline")]) {
    replies.push(ready, failure);
    await followJob(sourceJob, signal, levels => published.push(levels), noWait);
  }
  assert.deepEqual(published, [[level(1)], [level(1)], [level(1)]]);
});

test("Cancellation interrupts a pending wait and prevents further polling", async () => {
  replies.push({ engine: CHOSEN, mastered: false });
  const pending = followJob(nativeJob, signal, assert.fail);
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(calls.length, 1);
});

test("Polls retry transient errors only, never a failed job or a rate limit", async () => {
  replies.push(new Error("offline"), Response.json({}, { status: 503 }),
    { engine: CHOSEN, mastered: false, error: "invalid_audio" },
    Response.json({}, { status: 429 }));
  await assert.rejects(followJob(nativeJob, signal, assert.fail, noWait), { terminal: true, code: "invalid_audio" });
  await assert.rejects(followJob(nativeJob, signal, assert.fail, noWait), { status: 429 });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(c => c.path === statusPath && !c.body));
});

test("Only available public MP3s get a derived WAV option and signed paths stay intact", () => {
  const url = cdn + "clip.mp3";
  const wavUrl = cdn + "clip.wav";
  const signedUrl = url + "?signature=opaque";
  assert.deepEqual(downloadOptions({ url }, CLASSIC), [{ format: "MP3", url }, { format: "WAV", url: wavUrl }]);
  assert.deepEqual(downloadOptions({ url: signedUrl }, CLASSIC), [{ format: "MP3", url: signedUrl }]);
  assert.deepEqual(downloadOptions({ url: signedUrl, wavUrl }, CLASSIC).at(-1), { format: "WAV", url: wavUrl });
  assert.deepEqual(downloadOptions({ url: wavUrl }, CHOSEN), [{ format: "WAV", url: wavUrl }]);
  assert.deepEqual(playableLevels({ intensities: [
    level(0), level(6), level(1), { ...level(2), url: "javascript:broken" }, { ...level(3), url: cdn + "%7Bkey%7D" },
  ] }, CLASSIC), [level(1)]);
});

test("CloudFront fallback excludes the uploaded source and groups only unique variants", async () => {
  const s3Key = "tenant/song/My Mix.wav";
  const urls = [cdn + "tenant/song/My%20Mix.wav", cdn + "processed_mix_v2.wav",
    level(2).url, level(1).url, cdn + "{broken}.mp3", cdn + "malformed%"];
  replies.push({ mastered: true, urls });
  const published = [];
  await followJob({ ...sourceJob, jobId: null, s3Key }, signal, levels => published.push(levels), noWait);
  assert.deepEqual(published, [[{ level: 1, url: level(1).url }, { level: 2, url: level(2).url }]]);
  replies.push({ mastered: true, urls: [cdn + "tenant/song/My%20Mix.wav"] });
  assert.deepEqual(await probeClassic({ ...sourceJob, s3Key }, signal), []);
  assert.equal(calls[0].path, "/api/cf-probe?key=" + encodeURIComponent(s3Key) + "&ext=mp3,wav,m4a,flac");
});

const mixCost = {
  engine: MIX, quoteId: "unchanged", maxCredits: 11, benchmarkMs: 1540, benchmarkCredits: 2,
  credits: { credits: 42 },
};
const mixUpload = i => ({ ...signed, engine: MIX, s3Key: "tenant/stem" + i + ".wav" });
const testStems = () => [
  { file: wav({ channels: 1 }), role: "vocal", pan: -0.2, gainTrimDb: 1.5 },
  { file: wav(), role: "auto", pan: 0, gainTrimDb: 0 },
];

test("Chosen Mix validates the complete batch and sample rates before signing", async () => {
  assert.equal(Object.keys(stemRoles).length, 23);
  const stems = testStems();
  assert.match(stemProblem([{ file: { name: "mp3.mp3", size: 42 } }]), /wav/i);
  assert.match(stemProblem(Array(13).fill(stems[0])), /12/);
  assert.match(stemProblem(Array(2).fill({ file: { name: "big.wav", size: 300 * 1048576 } })), /500 MiB/);
  for (const batch of [
    stems.slice(0, 1), [...stems, { file: wav({ rate: 44100 }) }], [...stems, { file: wav({ truncate: true }) }],
  ]) await assert.rejects(quoteMix({ stems: batch }, signal, noop), /stems|sample rate|WAV/i);
  assert.equal(calls.length, 0);
});

test("Mix quotes reuse uploaded bytes, require confirmation, and preserve the exact quoted request", async () => {
  const stems = testStems(), uploads = new WeakMap(), puts = [], updates = [];
  const put = async (url, file, options) => {
    puts.push({ url, file, headers: options.headers });
    options.onUploadProgress({ loaded: file.size, total: file.size });
  };
  replies.push(new Response(null, { headers: { "X-Mastering-Engines": "classic,chosen-master, chosen-mix" } }));
  assert.deepEqual(await capabilities(signal), { configured: true, native: true, mix: true });
  replies.push(mixUpload(1), mixUpload(2), mixCost);
  const first = await quoteMix({ stems, amountPercent: 0 }, signal, p => updates.push(p), uploads, put);
  assert.deepEqual(puts, stems.map(({ file }) => ({ file, url: signed.uploadUrl, headers: signed.headers })));
  assert.deepEqual(calls.map(c => c.path), ["/api/mastering", "/api/upload-url", "/api/upload-url", "/api/mastering/quote"]);
  assert.ok(calls.slice(1).every(c => JSON.parse(c.body).engine === MIX));
  assert.equal(updates.at(-1).phase, "quoting");
  assert.equal(first.balance, 42);
  assert.equal(first.payload.sidechain.amountPercent, 0);
  assert.deepEqual(first.payload.stems, stems.map((s, i) => ({
    role: s.role, pan: s.pan, gainTrimDb: s.gainTrimDb, s3Key: mixUpload(i + 1).s3Key,
  })));
  stems[1].role = "brass";
  replies.push({ ...mixCost, quoteId: "updated" });
  const quote = await quoteMix({ stems, amountPercent: 21 }, signal, noop, uploads, put);
  assert.equal(puts.length, 2);
  assert.equal(first.payload.stems[1].role, "auto");
  assert.equal(quote.payload.stems[1].role, "brass");
  assert.equal(quote.payload.sidechain.amountPercent, 21);
  assert.equal(calls.filter(c => c.path === "/api/mastering" && c.method === "POST").length, 0);
  const billing = { maxCredits: 11, chargedCredits: null };
  replies.push({ engine: MIX, jobId: "mix-1", credits: { credits: 31 }, billing });
  const job = await submitMix(quote, " Album mix ", signal);
  assert.equal(job.balance, 31);
  assert.ok(calls.at(-1).headers["Idempotency-Key"]);
  assert.deepEqual(JSON.parse(calls.at(-1).body), {
    ...quote.payload, title: "Album mix", maxCredits: 11, quoteId: "updated",
  });
  assert.equal(calls.filter(c => c.path === "/api/mastering" && c.method === "POST").length, 1);
  const url = cdn + "mix.wav";
  const settlement = {
    ...billing, chargedCredits: 2.5, releasedCredits: 8.5, processingMs: 1925,
    stems: [{ role: "vocal", detectedRole: "vocal", confidence: 0.88, silent: false, presetId: "stem-vocal" }],
  };
  replies.push({ engine: MIX, mastered: false, url, billing }, { engine: MIX, mastered: true, url, billing: settlement });
  const receipts = [];
  await followJob(job, signal, (levels, data) => receipts.push({ levels, billing: data.billing }), noWait);
  assert.deepEqual(receipts, [{ levels: [{ level: 1, url, available: true }], billing: settlement }]);
  assert.deepEqual(downloadOptions({ url }, MIX), [{ url, format: "WAV" }]);
  assert.throws(() => playableLevels({ engine: CHOSEN, mastered: true, url }, MIX), /different engine/);
  assert.ok(calls.slice(-2).every(c => c.path === "/api/mastering/mix-1" && !c.body));
  await assert.rejects(probeClassic(job, signal), /Classic/);
});

test("Mix upload and quote mismatches cannot trigger a billable request", async () => {
  const selection = { stems: testStems(), amountPercent: 18 };
  replies.push({ ...signed, engine: CHOSEN });
  await assert.rejects(quoteMix(selection, signal, noop, new WeakMap(), assert.fail), /unavailable/);
  for (const patch of [{ maxCredits: 0 }, { benchmarkMs: null }, { engine: CHOSEN }, { quoteId: "" }]) {
    replies.push(mixUpload(1), mixUpload(2), { ...mixCost, ...patch });
    await assert.rejects(quoteMix(selection, signal, noop, new WeakMap(), noWait), /price/);
  }
  await assert.rejects(submitMix(undefined, "Mix", signal), /price/);
  assert.ok(calls.every(c => c.path !== "/api/mastering"));
});

test("Mix submission never retries a stale quote, failed acknowledgement or ambiguous connection", async () => {
  const quote = { ...mixCost, payload: { engine: MIX, stems: [] } };
  replies.push(Response.json({ code: "quote_required" }, { status: 409 }), { engine: CHOSEN, jobId: "odd" }, new Error("lost"));
  await assert.rejects(submitMix(quote, "", signal), /fresh quote/);
  await assert.rejects(submitMix(quote, "", signal), { jobId: "odd" });
  await assert.rejects(submitMix(quote, "", signal), /confirm submission/);
  assert.equal(calls.length, 3);
  replies.push({ engine: MIX, error: "invalid_audio", billing: { chargedCredits: 0, releasedCredits: 11 } });
  await assert.rejects(followJob({ engine: MIX, jobId: "bad" }, signal, noop, noWait),
    { terminal: true, billing: { chargedCredits: 0, releasedCredits: 11 } });
  assert.equal(calls.length, 4);
});

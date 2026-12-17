import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { beforeEach, test } from "node:test";

// Evaluate the real route handlers without Next, a listening server or credentials.
const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const moduleUrl = code => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const proxy = moduleUrl(await read("lib/chosenMastersProxy.js"));
async function route(path) {
  const source = await read("app/api/" + path + "/route.js");
  return import(moduleUrl(source.replace("@/lib/chosenMastersProxy", proxy)));
}
const upload = await route("upload-url");
const submit = await route("mastering");
const status = await route("mastering/[jobId]");
const audio = await route("mastering/[jobId]/audio");
const base = "https://upstream.example/api/b2b/mastering";
const native = "chosen-master";
const s3Key = "tenant/song/mix.wav";
const file = { fileName: "mix.wav", fileType: "audio/wav" };
const origin = "https://partner.example";
const post = body => new Request(origin + "/api/mastering", {
  method: "POST", body: JSON.stringify(body),
  headers: { origin, "Idempotency-Key": "job-once", "x-api-key": "untrusted" },
});
const supported = () => new Response(null, {
  headers: { "X-Mastering-Engines": "classic, chosen-master" },
});

let calls;
let replies;
beforeEach(t => {
  process.env.CM_API_KEY = "test-key";
  process.env.PARENT_BASE_URL = "https://upstream.example/";
  delete process.env.CM_API_DOMAIN;
  calls = [];
  replies = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, ...options });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, "Unexpected upstream request");
    return next;
  });
});

test("Classic remains the default on older APIs and preserves all three modes", async () => {
  const signed = { uploadUrl: "https://storage.example/put", s3Key, headers: { "Content-Type": "audio/wav" } };
  replies.push(Response.json(signed));
  assert.deepEqual(await (await upload.POST(post(file))).json(), signed);
  assert.equal(calls[0].url, base + "/upload-url");
  assert.deepEqual(JSON.parse(calls[0].body), file);
  for (const mode of ["process", "warm", "lite"]) {
    const result = { success: true, jobId: "old", status: "queued" };
    replies.push(Response.json(result, { status: 202, headers: { "x-request-id": "trace" } }));
    const response = await submit.POST(post({ s3Key, mode, sizeBytes: 1572864, profile: "old" }));
    assert.equal(response.status, 202);
    assert.equal(response.headers.get("x-upstream-request-id"), "trace");
    assert.deepEqual(await response.json(), result);
    const call = calls.at(-1);
    assert.equal(call.url, base);
    assert.equal(call.headers["x-api-key"], "test-key");
    assert.equal(call.headers["x-api-domain"], origin);
    assert.equal(call.headers["Idempotency-Key"], "job-once");
    assert.deepEqual(JSON.parse(call.body), {
      s3Key, key: s3Key, mode, sizeBytes: 1572864, ext: "wav", size: 1.5, sizeMB: 1.5,
    });
  }
  assert.deepEqual(calls.map(c => c.method), ["POST", "POST", "POST", "POST"]);
});

test("Explicit Classic accepts the key alias and configured domain override", async () => {
  process.env.CM_API_DOMAIN = "partner.example";
  replies.push(Response.json({ jobId: "old" }));
  assert.equal((await submit.POST(post({ engine: "classic", key: s3Key }))).status, 200);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.engine, "classic");
  assert.equal(body.s3Key, s3Key);
  assert.equal(calls[0].headers["x-api-domain"], "partner.example");
});

test("HEAD advertises only confirmed engines and never sends the private key", async () => {
  replies.push(supported(), new Response(null));
  const enabled = await submit.HEAD();
  assert.equal(enabled.headers.get("x-mastering-engines"), "classic, chosen-master");
  assert.equal(enabled.headers.get("x-mastering-configured"), "true");
  assert.equal((await submit.HEAD()).headers.get("x-mastering-engines"), "classic");
  assert.ok(calls.every(c => c.method === "HEAD" && !c.headers && c.url === base && c.cache === "no-store"));
  delete process.env.CM_API_KEY;
  const unconfigured = await submit.HEAD();
  assert.equal(unconfigured.headers.get("x-mastering-engines"), "classic");
  assert.equal(unconfigured.headers.get("x-mastering-configured"), "false");
  assert.equal((await upload.POST(post(file))).status, 500);
  assert.equal((await submit.POST(post({ s3Key, engine: native }))).status, 500);
  assert.equal(calls.length, 2);
});

test("Chosen Master is explicit on upload and submission with no downgrade", async () => {
  const signed = { success: true, s3Key, engine: native, credits: { warning: { requiredCredits: 2 } } };
  const queued = { success: true, jobId: "new", engine: native, status: "queued" };
  replies.push(supported(), Response.json(signed), supported(), Response.json(queued, { status: 202 }));
  assert.deepEqual(await (await upload.POST(post({ ...file, engine: native }))).json(), signed);
  const result = await submit.POST(post({ s3Key, mode: "process", engine: native }));
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), queued);
  assert.deepEqual(calls.map(c => [c.url, c.method]), [
    [base, "HEAD"], [base + "/upload-url", "POST"], [base, "HEAD"], [base, "POST"],
  ]);
  assert.deepEqual(JSON.parse(calls[1].body), { ...file, engine: native });
  assert.equal(JSON.parse(calls[3].body).engine, native);
  assert.equal(calls[3].headers["Idempotency-Key"], "job-once");
});

test("A legacy, disabled or unreachable API never receives a native POST", async () => {
  for (const [handler, data] of [[upload, file], [submit, { s3Key }]]) {
    for (const reply of [
      new Response(null),
      new Response(null, { headers: { "X-Mastering-Engines": "classic" } }),
      new Response(null, { status: 405 }),
      new Error("offline"),
    ]) {
      replies.push(reply);
      const response = await handler.POST(post({ ...data, engine: native }));
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, "engine_unavailable");
    }
  }
  assert.equal(calls.length, 8);
  assert.ok(calls.every(c => c.method === "HEAD"));
});

test("Version mismatches stop at the upload or preserve the job ID without retrying", async () => {
  replies.push(supported(), Response.json({ s3Key, uploadUrl: "ignored" }));
  assert.equal((await upload.POST(post({ ...file, engine: native }))).status, 503);
  replies.push(supported(), Response.json({ jobId: "mismatch", engine: "classic" }));
  const response = await submit.POST(post({ s3Key, engine: native }));
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.code, "unexpected_engine");
  assert.equal(body.jobId, "mismatch");
  assert.equal(calls.length, 4);
});

test("Validation errors and upstream credit failures never retry another engine", async () => {
  assert.equal((await upload.POST(post({ ...file, engine: "other" }))).status, 400);
  assert.equal((await submit.POST(post({ s3Key, engine: native, mode: "lite" }))).status, 400);
  assert.equal(calls.length, 0);
  const denied = { code: "insufficient_credits", requiredCredits: 2 };
  replies.push(supported(), Response.json(denied, { status: 403 }));
  const response = await submit.POST(post({ s3Key, engine: native }));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), denied);
  assert.equal(calls.length, 2);
});

test("Polling and the audio endpoint pass both output layouts through", async () => {
  for (const engine of ["classic", native]) {
    const job = { engine, mastered: true, url: "https://storage.example/result.wav" };
    const intensities = (engine === native ? [1] : [1, 2, 3, 4, 5])
      .map(level => ({ level, available: true, url: job.url + "?v=" + level }));
    replies.push(Response.json(job), Response.json({ intensities }));
    const context = { params: Promise.resolve({ jobId: "track" }) };
    const request = new Request(origin + "/api/mastering/track", { headers: { origin } });
    assert.deepEqual(await (await status.GET(request, context)).json(), job);
    assert.equal(calls.at(-1).url, base + "/track");
    const query = new Request(request.url + "/audio?intensity=all", { headers: { origin } });
    assert.deepEqual(await (await audio.GET(query, context)).json(), { intensities });
    assert.equal(calls.at(-1).url, base + "/track/audio?intensity=all");
    assert.equal(calls.at(-1).headers["x-api-domain"], origin);
  }
});

const quote = await route("mastering/quote");
const mix = { engine: "chosen-mix", stems: [{ s3Key, role: "vocal" }, { s3Key: "tenant/bass.wav" }], sidechain: { amountPercent: 18 } };
const terms = { engine: mix.engine, quoteId: "same", benchmarkMs: 1540, benchmarkCredits: 2, maxCredits: 11 };
const allEngines = () => new Response(null, { headers: { "X-Mastering-Engines": "classic, chosen-master, chosen-mix, unknown" } });

test("Mix capability, upload, quote and submission are independently guarded and correctly routed", async () => {
  const confirmed = { ...mix, quoteId: terms.quoteId, maxCredits: terms.maxCredits, title: "Final mix" };
  replies.push(allEngines(), allEngines(), Response.json({ engine: mix.engine, s3Key }),
    allEngines(), Response.json(terms), allEngines(), Response.json({ engine: mix.engine, jobId: "new" }, { status: 202 }));
  assert.equal((await submit.HEAD()).headers.get("X-Mastering-Engines"), "classic, chosen-master, chosen-mix");
  assert.equal((await upload.POST(post({ ...file, engine: mix.engine }))).status, 200);
  assert.deepEqual(await (await quote.POST(post(mix))).json(), terms);
  assert.equal((await submit.POST(post(confirmed))).status, 202);
  assert.deepEqual(calls.filter(c => c.method === "POST").map(c => [c.url, JSON.parse(c.body)]), [
    [base + "/upload-url", { ...file, engine: mix.engine }], [base + "/quote", mix], [base, confirmed],
  ]);
  assert.equal(calls.filter(c => c.method === "HEAD").length, 4);
  assert.equal(calls.at(-1).headers["Idempotency-Key"], "job-once");
  assert.equal(calls.at(-3).headers["Idempotency-Key"], undefined);
  assert.ok(calls.filter(c => c.method === "POST").every(c => c.headers["x-api-key"] === "test-key"));
});

test("Missing quote acceptance, wrong routes or unavailable upstream never fall back to a single master", async () => {
  assert.equal((await quote.POST(post({ s3Key, engine: native }))).status, 400);
  assert.equal((await submit.POST(post(mix))).status, 400);
  assert.equal((await submit.POST(post({ ...mix, engine: "classic", s3Key }))).status, 400);
  assert.equal((await submit.POST(post({ ...mix, ...terms, s3Key }))).status, 400);
  assert.equal(calls.length, 0);
  replies.push(supported(), supported(), supported());
  assert.equal((await upload.POST(post({ ...file, engine: mix.engine }))).status, 503);
  assert.equal((await quote.POST(post(mix))).status, 503);
  assert.equal((await submit.POST(post({ ...mix, ...terms }))).status, 503);
  assert.ok(calls.every(c => c.method === "HEAD"));
  replies.push(allEngines(), Response.json({ engine: native }), allEngines(), new Error("offline"));
  assert.equal((await quote.POST(post(mix))).status, 503);
  assert.equal((await quote.POST(post(mix))).status, 502);
  assert.ok(calls.every(c => c.method === "HEAD" || c.url === base + "/quote"));
});

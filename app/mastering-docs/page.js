import Link from "next/link";
import { Icon } from "../Artwork";
import Snippet from "./Snippet";

export const metadata = { title: "Integration guide · Chosen Masters API" };

const sections = [
  ["setup", "Server setup"], ["engines", "Choose an engine"], ["upload", "Upload a track"],
  ["submit", "Start mastering"], ["results", "Check the job"], ["playback", "Listen and download"],
  ["errors", "Recovery and limits"], ["mix", "Mix WAV stems"],
];

const setup = `CM_API_KEY=your-private-key
PARENT_BASE_URL=https://chosenmasters.com
# Optional, for a server with an explicit domain binding
# CM_API_DOMAIN=http://localhost:3000`;

const selection = `// Server-side JavaScript. Keep these headers off the upload PUT.
const base = process.env.PARENT_BASE_URL || "https://chosenmasters.com";
const api = base + "/api/b2b/mastering";
const headers = {
  "x-api-key": process.env.CM_API_KEY,
  "x-api-domain": process.env.CM_API_DOMAIN || appOrigin,
  "Content-Type": "application/json",
};

const native = ["chosen-master", "chosen-mix"].includes(selectedEngine);
const selection = native ? { engine: selectedEngine } : {};

async function checkEngine() {
  if (!native) return;
  const head = await fetch(api, { method: "HEAD", cache: "no-store" });
  const engines = head.headers.get("X-Mastering-Engines") || "";
  if (!head.ok || !engines.split(",").map(x => x.trim()).includes(selectedEngine)) {
    throw new Error("Selected engine unavailable");
  }
}

async function call(path, options = {}) {
  const res = await fetch(api + path, {
    cache: "no-store", headers, ...options,
  });
  const data = await res.json();
  if (!res.ok || data.error || data.success === false) {
    throw new Error(data.error || data.code || "API request failed");
  }
  if (native && data.engine !== selectedEngine) {
    throw new Error("Check the engine before continuing");
  }
  return data;
}`;

const upload = `await checkEngine();
const signed = await call("/upload-url", {
  method: "POST",
  body: JSON.stringify({
    fileName: "mix.wav", fileType: "audio/wav", ...selection,
  }),
});
// Return signed.uploadUrl, signed.headers and signed.s3Key to your client.`;

const put = `// Browser. file is the selected File and signed came from your proxy.
const uploaded = await fetch(signed.uploadUrl, {
  method: "PUT", headers: signed.headers, body: file,
});
if (!uploaded.ok) throw new Error("Upload failed");`;

const submit = `// Classic and Chosen Master only. Server, after upload. Use the exact s3Key from the signed response.
await checkEngine();
const job = await call("", {
  method: "POST",
  headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
  body: JSON.stringify({
    s3Key: signed.s3Key, mode: "process", ...selection,
  }),
});
const jobPath = "/" + encodeURIComponent(job.jobId);`;

const poll = `// Server. Stop on errors and back off between checks.
let result;
for (let i = 0; i < 44; i++) {
  result = await call(jobPath);
  if (result.mastered && result.url) break;
  await new Promise(resolve =>
    setTimeout(resolve, Math.min(3000 + i * 2000, 30000))
  );
}
if (!result?.mastered || !result.url) {
  throw new Error("Still processing. Resume with the same job ID.");
}`;

const playback = `// Server. Return these playable URLs to your authenticated client.
const audio = await call(jobPath + "/audio?intensity=all");
const ready = audio.intensities.filter(item => item.available && item.url);
const preferred = ready.find(item => item.level === 3) || ready[0];
const playbackUrl = preferred?.url || result.url;`;

const mixQuote = `// Server. Use selectedEngine = "chosen-mix" in the helper above.
// Upload each file separately and keep its signed s3Key.
const mix = {
  engine: "chosen-mix",
  stems: [
    { s3Key: vocalKey, role: "vocal", gainTrimDb: -1, pan: 0 },
    { s3Key: drumKey, role: "auto" },
  ],
  sidechain: { amountPercent: 18 },
};
await checkEngine();
const quote = await call("/quote", {
  method: "POST", body: JSON.stringify(mix),
});
// Show maxCredits and benchmarkCredits per benchmarkMs to the user.
// Save this quote and mix together until the user confirms.`;

const mixSubmit = `// Server. Run only after a separate confirmation of this quote.
async function confirmMix(mix, quote) {
  await checkEngine();
  return call("", {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      ...mix,
      quoteId: quote.quoteId,
      maxCredits: quote.maxCredits,
      title: "Session mix",
    }),
  });
}
// Use the returned jobId in the polling example above.`;

function Topic({ n, children }) {
  const [id, title] = sections[n];
  return <section id={id}><h2><span>0{n + 1}</span>{title}</h2>{children}</section>;
}

export default function Guide() {
  return (
    <main className="wrap docs">
      <Link href="/" className="back"><Icon name="back" /> Mastering studio</Link>
      <h1>Integration guide<span>.</span></h1>
      <p>Master one track or mix a set of aligned stems with the demo API.</p>
      <div className="manual">
        <aside><nav aria-label="On this page">
          {sections.map(([id, title]) => <a key={id} href={"#" + id}>{title}</a>)}
        </nav></aside>
        <article>
          <Topic n={0}>
            <p>Copy <code>.env.example</code> to <code>.env.local</code> and add your <a href="https://chosenmasters.com/ai-mastering-api">Chosen Masters API key</a>. Restart the demo after changing these settings. Keep your key on the server.</p>
            <Snippet label=".env.local" code={setup} />
            <p>The demo’s proxy sends the configured domain or infers the app origin. Match the domain in your API account. Before sharing a deployment, restrict access to the proxy so visitors can’t spend your credits.</p>
          </Topic>
          <Topic n={1}>
            <p><b>Classic · 1 credit.</b> Omit <code>engine</code> for compatibility. Modern uses <code>process</code>. Warm and Lite use <code>warm</code> and <code>lite</code>. The API serves five intensities and matching MP3 and WAV files.</p>
            <p><b>Chosen Master · 2 credits.</b> The Classic Three Band preset renders one 24-bit WAV. Send <code>engine: &quot;chosen-master&quot;</code> on both requests. Only <code>process</code> is supported. An omitted engine at submission selects Classic even after a native upload.</p>
            <p><b>Chosen Mix · metered.</b> Combine 2–12 stems into one stereo 24-bit WAV. Send <code>chosen-mix</code> on every upload, request a maximum price and get confirmation. <a href="#mix">See the mixing workflow</a>.</p>
            <p>The examples share a server-side API helper. Supply your app’s verified <code>appOrigin</code> and the user’s <code>selectedEngine</code>. Older servers can ignore unknown fields, so confirm support before a paid request.</p>
            <Snippet label="Engine availability" code={selection} />
          </Topic>
          <Topic n={2}>
            <p>Classic accepts WAV, MP3, AIFF, FLAC, OGG and M4A. Chosen Master and Chosen Mix each need a mono or stereo WAV from 22.05 to 192 kHz, with 16-, 24- or 32-bit PCM or 32-bit float. The demo limit is 500 MiB and the API can set a lower limit.</p>
            <Snippet label="POST /api/b2b/mastering/upload-url" code={upload} />
            <p>Upload the original bytes directly to the signed URL before expiry. Use only the returned upload headers.</p>
            <Snippet label="PUT to storage" code={put} />
          </Topic>
          <Topic n={3}>
            <p>For Classic and Chosen Master, the existing <code>/api/mastering</code> proxy forwards this request. Store the returned job ID so you can check the job again without a second submission.</p>
            <Snippet label="POST /api/b2b/mastering" code={submit} />
            <p>A queued job returns HTTP 202. A previously submitted native upload can return its existing job. Invalid audio discovered during processing may use credits. The demo checks WAV headers before requesting an upload.</p>
          </Topic>
          <Topic n={4}>
            <p>The status response can include an expected URL before delivery. Wait for <code>mastered</code> and a playable URL. Stop on a terminal error even when the HTTP response is successful.</p>
            <Snippet label="GET /api/b2b/mastering/{jobId}" code={poll} />
          </Topic>
          <Topic n={5}>
            <p>Classic may deliver levels at different times. Choose level 3 when available or let the listener pick another level. Chosen Master and Chosen Mix each return level 1. The status URL already points to the WAV.</p>
            <Snippet label="GET /api/b2b/mastering/{jobId}/audio" code={playback} />
            <p>The demo uses a local object URL for the original so the comparison plays the actual input. Supply the selected result URL to your audio player and download link. Keep signed URLs intact. Use <b>Check CloudFront</b> only for older Classic jobs.</p>
          </Topic>
          <Topic n={6}>
            <p>On 401 or 403, check the key, registered domain and credit balance. On 429, stop polling and check the rate limit. Localhost is limited to 50 requests a month per endpoint, API key and public IP. Each status check counts.</p>
            <p>On <code>engine_unavailable</code>, retry the availability check or deliberately select Classic. If a submission timed out, check your account before starting a new job. <b>Pause checks</b> stops polling locally while the job continues. <b>Check job</b> resumes it.</p>
          </Topic>
          <Topic n={7}>
            <p>Export 2–12 mono or stereo WAV stems with the same start point and sample rate. Use the formats above. Each stem can contain up to 20 million frames, with 80 million frames and 500 MiB combined. The data header must appear in the first 64 KiB. Shorter parts end in silence.</p>
            <p>Set <code>selectedEngine</code> to <code>chosen-mix</code>. Check its advertised availability, sign each WAV using its own descriptive filename and PUT its audio. Keep the order of the returned storage keys. Use the separate quote route before submitting a job.</p>
            <Snippet label="POST /api/b2b/mastering/quote" code={mixQuote} />
            <p>Use <code>auto</code> for detection or choose a role from <code>kick, snare, clap, drums, hats, cymbals, toms, percussion, bass, sub, vocal, backing, music, synth, keys, pad, guitar, acoustic, strings, brass, wind, fx</code>. Optional <code>gainTrimDb</code> runs from −12 to +12. Set <code>pan</code> between −1 and 1 for left to right. The sidechain lowers other parts on drum hits. Set <code>amountPercent</code> between 0 and 42, with 0 for off.</p>
            <p>A quote uses no credits. Show <code>maxCredits</code> and the returned rate of <code>benchmarkCredits</code> per <code>benchmarkMs</code> milliseconds of processing. Get separate approval for that maximum before posting the same stems, order and settings. If they change, or the API returns <code>quote_required</code>, refresh the quote and ask again.</p>
            <Snippet label="POST /api/b2b/mastering" code={mixSubmit} />
            <p>The API reserves the maximum and bills the measured processing time to the nearest 0.01 credit, with a minimum of 0.01 on success. The charge never exceeds the quote. The API returns unused credits and refunds failed mixes in full. Poll the same status route and read <code>billing.processingMs</code>, <code>chargedCredits</code>, <code>releasedCredits</code> and <code>stems</code> from the billing object. Each stem includes the applied and detected roles, a heuristic confidence score and a silence flag.</p>
          </Topic>
        </article>
      </div>
    </main>
  );
}

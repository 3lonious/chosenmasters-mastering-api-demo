# Chosen Masters mastering API demo

A Next.js studio for mastering tracks and mixing aligned WAV stems. Audition a master beside its original or download a finished mix. The API key stays on the server. Open `/mastering-docs` for copyable integration examples.

| Engine | Request | Result | Price per job |
| --- | --- | --- | ---: |
| Classic | Omit `engine` and choose `process` (Modern), `warm` or `lite` | Five levels with MP3 and WAV files | 1 credit |
| Chosen Master | Send `"engine": "chosen-master"` on both POSTs and use `process` | One Classic Three Band master in 24-bit WAV | 2 credits |
| Chosen Mix | Send `"engine": "chosen-mix"` on uploads, quote and submission | One stereo 24-bit WAV | Measured processing time up to your accepted quote |

## Local setup

Use Node 22.13 or later and npm. In a new copy of the demo, run these commands.

```sh
npm ci
cp .env.example .env.local
```

Set `CM_API_KEY` in `.env.local` to your [Chosen Masters API key](https://chosenmasters.com/ai-mastering-api). When upgrading an existing installation, keep its `.env.local`. Existing variable names and proxy routes still work.

- `PARENT_BASE_URL` defaults to `https://chosenmasters.com`. Use your trusted API host, without the API path.
- `CM_API_DOMAIN` optionally overrides the domain sent by the server. Otherwise the proxy infers the incoming origin. Match it to the domain registered in your API account.
- `NEXT_PUBLIC_MASTERING_CLOUDFRONT_URL` supplies the optional Classic delivery check. Normal playback uses URLs returned by the API.

Run `npm run dev` from the downloaded app, then open [the studio](http://localhost:3000). This demo uses your real balance. Anyone with access to the proxy can spend it. Use a private development environment or protect the routes with your application's authentication and usage limits before deployment. Keep the key out of client code, logs, and source control.

## Compatibility and delivery

The server-side proxy keeps the original routes and forwards the API key and domain. You do not need to configure a new processing URL.

| Demo route | Upstream route |
| --- | --- |
| `POST /api/upload-url` | `POST /api/b2b/mastering/upload-url` |
| `HEAD /api/mastering` | `HEAD /api/b2b/mastering` |
| `POST /api/mastering/quote` | `POST /api/b2b/mastering/quote` |
| `POST /api/mastering` | `POST /api/b2b/mastering` |
| `GET /api/mastering/{jobId}` | `GET /api/b2b/mastering/{jobId}` |
| `GET /api/mastering/{jobId}/audio?intensity=all` | `GET /api/b2b/mastering/{jobId}/audio?intensity=all` |

Classic works with earlier API versions. The selector starts on Classic, with Modern as its default sound. The old `/api/cf-probe` remains available for Classic delivery checks. The studio plays a local copy of the input when comparing versions, including with servers that return a processed URL in the original field.

Chosen Master requires the server to advertise `chosen-master` in `X-Mastering-Engines` and acknowledge the engine on both requests. The demo checks support again before each native POST. An older server cannot silently substitute Classic through the selector. If the native option is unavailable, choose Classic deliberately or refresh the availability check after updating the API.

The browser sends the original bytes directly to the signed upload URL. Chosen Master accepts mono and stereo WAV files at 22.05–192 kHz with 16-, 24- or 32-bit PCM or 32-bit floating point. The demo checks the header and the 500 MiB cap before signing. The API can set a smaller limit. Invalid single-track masters may still consume credits.

For a queued job, keep the job ID. The demo checks progress with GET requests, slowing down as a job runs. A network failure during submission can leave the result uncertain. Check your account before starting another master. Pausing the checks leaves processing running. The API limits localhost to 50 monthly requests per endpoint, API key and public IP, including status checks.

## Chosen Mix

1. Select Chosen Mix. The proxy checks for `chosen-mix` in `X-Mastering-Engines` before each upload, quote and submission. Older servers keep their existing engines.
2. Choose 2–12 mono or stereo WAVs with a common sample rate and start time. The format limits above apply. Maximum sizes are 500 MiB combined, 20 million frames per stem and 80 million total. The data header must fit in the first 64 KiB.
3. Leave roles on Auto detect or pick from 22 roles. Set each stem’s gain trim and pan. Drum sidechain depth ranges from 0% (off) to 42%.
4. Choose **Upload & quote**. The demo signs and uploads each WAV separately and requests a quote without spending credits. It reuses completed uploads from this session if you adjust a setting. Changing the selection or controls clears the quote.
5. Review the maximum and processing rate before pressing **Confirm mix**. The API reserves `maxCredits` and charges measured `processingMs × benchmarkCredits / benchmarkMs`, rounded to the nearest 0.01 credit with a minimum of 0.01. The charge is capped at the accepted quote. The API releases any excess and fully refunds failed mixes.
6. Listen to the stereo result, download the WAV and review the receipt. The per-stem report shows detected and applied roles, a heuristic confidence score and any stems skipped as silent. See [the demo guide](http://localhost:3000/mastering-docs#mix) for request examples.

## Verification

- `npm test` runs mock client and proxy tests without API keys, live uploads or charges.
- `npm run lint` checks the application and test code.
- `npm run build` and `npm start` are the standard release commands for a standalone deployment of this demo.

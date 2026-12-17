export function resolveParentBase() {
  return (process.env.PARENT_BASE_URL || "https://chosenmasters.com").replace(
    /\/+$/,
    ""
  );
}

export function resolvePartnerKey() {
  return process.env.CM_API_KEY?.trim() || "";
}

function firstHeaderValue(value) {
  if (!value) return "";
  return String(value).split(",")[0].trim();
}

function inferApiDomain(request) {
  const configured = process.env.CM_API_DOMAIN;
  if (configured && configured.trim()) {
    return configured.trim();
  }

  const origin = request.headers.get("origin");
  if (origin && origin.trim()) {
    return origin.trim();
  }

  const referer = request.headers.get("referer");
  if (referer && referer.trim()) {
    return referer.trim();
  }

  const host = firstHeaderValue(
    request.headers.get("x-forwarded-host") || request.headers.get("host")
  );
  if (!host) return "";

  const proto =
    firstHeaderValue(request.headers.get("x-forwarded-proto")) ||
    (host.includes("localhost") || host.startsWith("127.") ? "http" : "https");

  return `${proto}://${host}`;
}

export function buildMasteringHeaders(
  request,
  { contentType = false, idempotencyKey } = {}
) {
  const apiKey = resolvePartnerKey();
  const apiDomain = inferApiDomain(request);
  const headers = {
    Accept: "application/json",
    "x-api-key": apiKey,
  };

  if (contentType) {
    headers["Content-Type"] = "application/json";
  }

  if (apiDomain) {
    headers["x-api-domain"] = apiDomain;
  }

  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }

  return headers;
}

const MASTERING_PATH = "/api/b2b/mastering";
const supportedEngines = ["chosen-master", "chosen-mix"];

export const postHeaders = {
  "Access-Control-Allow-Origin": "*",
  Vary: "Origin",
  "Access-Control-Allow-Methods": "POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers":
    "content-type, x-api-key, x-api-domain, authorization, idempotency-key",
  "Access-Control-Expose-Headers":
    "X-Mastering-Engines, X-Mastering-Configured, X-Upstream-Request-Id, Retry-After",
  "Access-Control-Max-Age": "86400",
  "Cache-Control": "no-store",
};

export function proxyError(status, error, code, jobId) {
  return Response.json({ error, code, jobId }, { status, headers: postHeaders });
}

// Older API releases ignore unknown engine fields and could charge for Classic.
// Check the same upstream before *each* native POST, even for direct callers.
export async function availableEngines() {
  if (!resolvePartnerKey()) return [];
  try {
    const probe = await fetch(resolveParentBase() + MASTERING_PATH, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const engines = probe.headers.get("X-Mastering-Engines") || "";
    const advertised = engines.split(",").map(name => name.trim());
    return probe.ok ? supportedEngines.filter(engine => advertised.includes(engine)) : [];
  } catch {
    return [];
  }
}

export async function forwardMasteringPost(request, payload, { upload = false, quote = false } = {}) {
  if (!resolvePartnerKey()) return proxyError(500, "Missing CM_API_KEY");
  const { engine, mode } = payload;
  const native = supportedEngines.includes(engine);
  const label = engine === "chosen-mix" ? "Chosen Mix" : "Chosen Master";
  if (quote && engine !== "chosen-mix") {
    return proxyError(400, "Quotes are for Chosen Mix only.", "unsupported_engine");
  }
  if (engine !== undefined && engine !== "classic" && !native) {
    return proxyError(400, "Choose classic, chosen-master or chosen-mix.", "unsupported_engine");
  }
  if (native && mode !== undefined && mode !== "process") {
    return proxyError(400, label + " supports process mode only.", "unsupported_mode");
  }
  if (native && !(await availableEngines()).includes(engine)) {
    return proxyError(503, label + " is unavailable. No job was submitted.", "engine_unavailable");
  }

  const target = resolveParentBase() + MASTERING_PATH + (upload ? "/upload-url" : quote ? "/quote" : "");
  let upstream;
  let text;
  try {
    upstream = await fetch(target, {
      method: "POST",
      headers: buildMasteringHeaders(request, {
        contentType: true,
        idempotencyKey: upload || quote ? undefined : request.headers.get("Idempotency-Key"),
      }),
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(upload ? 15000 : 25000),
    });
    text = await upstream.text();
  } catch {
    if (quote) return proxyError(502, "Couldn’t retrieve a quote. No job was submitted.", "quote_unavailable");
    return upload
      ? proxyError(502, "The upload service did not respond.", "upload_unavailable")
      : proxyError(502, "Submission could not be confirmed. Check the job before retrying.", "submission_unconfirmed");
  }

  // Stop before a PUT if an old upload handler signed the wrong engine.
  // Never automatically retry a submission that may already be billable.
  if (native && upstream.ok) {
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      result = null;
    }
    if (result?.engine !== engine) {
      return upload || quote
        ? proxyError(503, "The API did not confirm " + label + ".", "engine_unavailable")
        : proxyError(502, "The API did not confirm " + label + ". Check the job before retrying.", "unexpected_engine", result?.jobId);
    }
  }

  const requestId =
    upstream.headers.get("x-request-id") ||
    upstream.headers.get("x-amzn-requestid") ||
    upstream.headers.get("x-upstream-request-id");
  const headers = new Headers(postHeaders);
  headers.set("Content-Type", upstream.headers.get("content-type") || "application/json");
  if (requestId) headers.set("x-upstream-request-id", requestId);
  const retryAfter = upstream.headers.get("Retry-After");
  if (retryAfter) headers.set("Retry-After", retryAfter);
  return new Response(text || "{}", { status: upstream.status, headers });
}

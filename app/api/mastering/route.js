import {
  availableEngines,
  forwardMasteringPost,
  postHeaders,
  proxyError,
  resolvePartnerKey,
} from "@/lib/chosenMastersProxy";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function OPTIONS() {
  return new Response(null, { headers: postHeaders });
}

export async function HEAD() {
  return new Response(null, {
    headers: {
      ...postHeaders,
      "X-Mastering-Configured": String(Boolean(resolvePartnerKey())),
      "X-Mastering-Engines": ["classic", ...await availableEngines()].join(", "),
    },
  });
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return proxyError(400, "Invalid JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return proxyError(400, "Expected a mastering job.");
  }

  if (body.engine === "chosen-mix") {
    if (!Array.isArray(body.stems) || body.stems.length < 2 || body.stems.length > 12 ||
        body.s3Key !== undefined || body.key !== undefined ||
        typeof body.quoteId !== "string" || !body.quoteId ||
        !Number.isSafeInteger(body.maxCredits) || body.maxCredits < 1) {
      return proxyError(400, "Confirm a quote for 2–12 WAV stems.", "quote_required");
    }
    return forwardMasteringPost(request, body);
  }
  if (body.stems !== undefined || body.quoteId !== undefined) {
    return proxyError(400, "Select chosen-mix for stems.", "unsupported_engine");
  }

  // Keep support for older clients' key and size aliases. The upstream
  // accepts s3Key and expects size in MiB. An omitted engine stays omitted.
  const s3Key = body.s3Key || body.key;
  if (!s3Key || typeof s3Key !== "string") return proxyError(400, "s3Key is required");
  const ext = String(body.ext || s3Key.split(".").pop() || "").toLowerCase().trim();
  const sizeMB =
    typeof body.sizeMB === "number"
      ? body.sizeMB
      : typeof body.size === "number"
      ? body.size
      : typeof body.sizeBytes === "number"
      ? Number((body.sizeBytes / 1048576).toFixed(2))
      : undefined;

  const payload = {
    ...body,
    s3Key,
    key: body.key || s3Key,
    ext: ext || undefined,
    sizeMB,
    size: sizeMB ?? body.size,
  };
  delete payload.profile;
  return forwardMasteringPost(request, payload);
}

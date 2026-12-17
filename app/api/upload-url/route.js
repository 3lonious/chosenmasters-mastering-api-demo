import {
  forwardMasteringPost,
  postHeaders,
  proxyError,
} from "@/lib/chosenMastersProxy";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function OPTIONS() {
  return new Response(null, { headers: postHeaders });
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return proxyError(400, "Invalid JSON body");
  }

  const fileName = String(body?.fileName || "").trim();
  const fileType = String(body?.fileType || "audio/wav").trim();
  if (!fileName) return proxyError(400, "Missing fileName");

  return forwardMasteringPost(
    request,
    { fileName, fileType, engine: body.engine },
    { upload: true }
  );
}

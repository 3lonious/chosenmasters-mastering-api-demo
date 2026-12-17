import { forwardMasteringPost, postHeaders, proxyError } from "@/lib/chosenMastersProxy";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function OPTIONS() {
  return new Response(null, { headers: postHeaders });
}

export async function POST(request) {
  const body = await request.json().catch(() => null);
  if (body?.engine !== "chosen-mix" || !Array.isArray(body.stems)) {
    return proxyError(400, "Request a chosen-mix quote with a stems array.");
  }
  const { engine, stems, sidechain } = body;
  return forwardMasteringPost(request, { engine, stems, sidechain }, { quote: true });
}

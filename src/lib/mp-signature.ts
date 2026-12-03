import { hexEqual, hmacHex } from "./hmac.ts";

export function mpManifest(dataId: string, requestId: string, ts: string) {
  return `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
}

export async function mpSignatureValid(input: {
  secret: string;
  signatureHeader: string | null;
  requestId: string | null;
  dataId: string;
}) {
  if (!input.secret || !input.signatureHeader || !input.requestId || !input.dataId) return false;
  const parts = new Map<string, string>();
  for (const piece of input.signatureHeader.split(",")) {
    const index = piece.indexOf("=");
    if (index <= 0) continue;
    parts.set(piece.slice(0, index).trim(), piece.slice(index + 1).trim());
  }
  const ts = parts.get("ts");
  const v1 = parts.get("v1");
  if (!ts || !/^\d{1,16}$/.test(ts) || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return false;
  const digest = await hmacHex(input.secret, mpManifest(input.dataId, input.requestId, ts));
  return hexEqual(digest, v1.toLowerCase());
}

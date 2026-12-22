const decoder = new TextDecoder("utf-8", { fatal: true });

export class HttpBodyTooLarge extends Error {}

function rawBytes(value: unknown): Uint8Array {
  if (typeof value === "string") return Buffer.from(value, "utf8");
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new Error("Unsupported HTTP body");
}

function scalar(value: unknown) {
  return (
    typeof value === "string" ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}

export async function boundedHttpJson(
  request: Request,
  limit: number,
): Promise<unknown> {
  const body: unknown = request.body;
  const out = new Uint8Array(limit);
  let at = 0;
  function append(value: unknown) {
    if (
      typeof value === "string" &&
      Buffer.byteLength(value, "utf8") > out.length - at
    )
      throw new HttpBodyTooLarge();
    const bytes = rawBytes(value);
    if (bytes.byteLength > out.length - at) throw new HttpBodyTooLarge();
    out.set(bytes, at);
    at += bytes.byteLength;
  }

  // Cloud Functions provides a request-shaped object whose original body
  // may already be materialized or expose a Node stream, not getReader().
  if (scalar(body)) append(body);
  else if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        append(value);
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else if (
    body &&
    typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
  ) {
    for await (const chunk of body as AsyncIterable<unknown>) append(chunk);
  } else {
    // Only use the runtime's raw-body method for a framed, uncompressed
    // request with a declared small size. Check actual bytes again before
    // parsing; never use request.json() directly (it hides the byte budget).
    const stated = request.headers.get("content-length");
    const encoding = request.headers.get("content-encoding");
    if (
      !stated ||
      !/^\d+$/.test(stated) ||
      Number(stated) < 1 ||
      (encoding !== null && encoding.trim().toLowerCase() !== "identity")
    )
      throw new Error("Unsupported HTTP framing");
    if (Number(stated) > limit) throw new HttpBodyTooLarge();
    if (typeof request.arrayBuffer !== "function")
      throw new Error("Unsupported raw HTTP body");
    append(await request.arrayBuffer());
    if (at !== Number(stated)) throw new Error("HTTP body length mismatch");
  }
  return JSON.parse(decoder.decode(out.subarray(0, at)));
}

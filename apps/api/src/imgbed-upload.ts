const imgbedUploadPath = "/api/upload/picgo";
const maxImageBytes = 5 * 1024 * 1024;
const maxResponseBytes = 8192;
const requestKeyPattern = /^[A-Za-z0-9_-]{16,64}$/;
const mainPathPattern =
  /^\/i\/20\d{2}\/(0[1-9]|1[0-2])\/p_[a-f0-9]{32}\.(jpg|png|gif|webp)$/;
const extensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
} as const;

type UploadCode =
  | "invalid_input"
  | "write_unavailable"
  | "idempotency_conflict"
  | "temporary_failure"
  | "legacy_link"
  | "invalid_response"
  | "read_unconfirmed";
const messages: Record<UploadCode, string> = {
  invalid_input: "图片类型、体积或上传操作编号不符合图床要求。",
  write_unavailable: "当前图床未开放上传或无上传权限。",
  idempotency_conflict: "同一上传操作使用了不同的文件。",
  temporary_failure: "图床未确认上传结果，未重试或切换到其他存储。",
  legacy_link: "图床返回了旧式图片链接，本次未创建永久引用。",
  invalid_response: "图床未返回白名单内的永久主图链接。",
  read_unconfirmed:
    "图床可能已收到图片，但未验证原图读回。未生成引用，不能盲目重传。",
};

export class ImgbedUploadError extends Error {
  readonly code: UploadCode;

  constructor(code: UploadCode) {
    super(messages[code]);
    this.code = code;
    this.name = "ImgbedUploadError";
  }
}

/** Only call with bytes already sanitized by the existing server-side decoder. */
export interface SanitizedImgbedInput {
  data: Uint8Array;
  mime: string;
  /** Must be stable per operation and scoped by the trusted caller, not provided by browser. */
  requestKey: string;
}

export interface ImgbedReference {
  kind: "imgbed_main";
  url: string;
}

interface ImgbedUploadOptions {
  origin: string;
  uploadToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

async function readReply(response: Response): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (
    !response.body ||
    response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase() !== "application/json" ||
    (declared !== null && Number(declared) > maxResponseBytes)
  ) {
    void response.body?.cancel().catch(() => {});
    throw new ImgbedUploadError("invalid_response");
  }

  const reader = response.body.getReader();
  const bytes = new Uint8Array(maxResponseBytes);
  let offset = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (offset + next.value.byteLength > maxResponseBytes) {
        void reader.cancel().catch(() => {});
        throw new ImgbedUploadError("invalid_response");
      }
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, offset),
      ),
    ) as unknown;
  } catch {
    throw new ImgbedUploadError("invalid_response");
  }
}

export function createImgbedUploader(options: ImgbedUploadOptions) {
  const origin = parseUrl(options.origin);
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (
    !origin ||
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    (options.origin !== origin.origin &&
      options.origin !== origin.origin + "/") ||
    !/^[\x21-\x7e]{1,1024}$/.test(options.uploadToken) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000
  ) {
    throw new ImgbedUploadError("invalid_input");
  }
  const endpoint = origin.origin + imgbedUploadPath;
  const request = options.fetch ?? fetch;
  const authorization =
    "Basic " +
    Buffer.from("api:" + options.uploadToken, "utf8").toString("base64");

  return async ({
    data,
    mime,
    requestKey,
  }: SanitizedImgbedInput): Promise<ImgbedReference> => {
    if (
      !(data instanceof Uint8Array) ||
      !data.byteLength ||
      data.byteLength > maxImageBytes ||
      !Object.hasOwn(extensions, mime) ||
      !requestKeyPattern.test(requestKey)
    ) {
      throw new ImgbedUploadError("invalid_input");
    }
    const extension = extensions[mime as keyof typeof extensions];
    const body = new FormData();
    body.set(
      "file",
      new Blob([Uint8Array.from(data)], { type: mime }),
      "image." + extension,
    );
    try {
      const response = await request(endpoint, {
        method: "POST",
        headers: {
          Authorization: authorization,
          "Idempotency-Key": requestKey,
        },
        body,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if ([401, 403, 404, 405].includes(response.status))
          throw new ImgbedUploadError("write_unavailable");
        if (response.status === 409)
          throw new ImgbedUploadError("idempotency_conflict");
        if (response.status === 413)
          throw new ImgbedUploadError("invalid_input");
        throw new ImgbedUploadError("temporary_failure");
      }
      const json = await readReply(response);
      if (
        !json ||
        typeof json !== "object" ||
        !("success" in json) ||
        json.success !== true ||
        !("result" in json) ||
        !Array.isArray(json.result) ||
        json.result.length !== 1 ||
        typeof json.result[0] !== "string"
      ) {
        throw new ImgbedUploadError("invalid_response");
      }
      const url = parseUrl(json.result[0]);
      if (
        !url ||
        url.origin !== origin.origin ||
        url.username ||
        url.password ||
        json.result[0] !== origin.origin + url.pathname
      ) {
        throw new ImgbedUploadError("invalid_response");
      }
      if (url.pathname.startsWith("/api/img/"))
        throw new ImgbedUploadError("legacy_link");
      if (
        !mainPathPattern.test(url.pathname) ||
        !url.pathname.endsWith("." + extension)
      ) {
        throw new ImgbedUploadError("invalid_response");
      }
      return { kind: "imgbed_main", url: url.href };
    } catch (error) {
      if (error instanceof ImgbedUploadError) throw error;
      throw new ImgbedUploadError("temporary_failure");
    }
  };
}

/** A public reference is usable only if the exact uploaded image can be read back without a session. */
export function createVerifiedImgbedUploader(options: ImgbedUploadOptions) {
  const upload = createImgbedUploader(options);
  const request = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  return async (input: SanitizedImgbedInput): Promise<ImgbedReference> => {
    if (
      !(input.data instanceof Uint8Array) ||
      !input.data.byteLength ||
      input.data.byteLength > maxImageBytes
    ) {
      throw new ImgbedUploadError("invalid_input");
    }
    // Use a single bounded snapshot even if the caller mutates its input during the upload.
    const submitted = { ...input, data: Uint8Array.from(input.data) };
    const reference = await upload(submitted);
    try {
      const response = await request(reference.url, {
        method: "GET",
        headers: { Accept: submitted.mime },
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const type = response.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      const encoding = response.headers
        .get("content-encoding")
        ?.trim()
        .toLowerCase();
      const length = response.headers.get("content-length");
      if (
        response.status !== 200 ||
        response.redirected ||
        !response.body ||
        type !== submitted.mime ||
        (encoding !== undefined && encoding !== "identity") ||
        (length !== null &&
          (!/^\d+$/.test(length) ||
            Number(length) !== submitted.data.byteLength))
      ) {
        void response.body?.cancel().catch(() => {});
        throw new ImgbedUploadError("read_unconfirmed");
      }

      const reader = response.body.getReader();
      let offset = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          if (
            next.value.byteLength > submitted.data.byteLength - offset ||
            !next.value.every(
              (byte, index) => byte === submitted.data[offset + index],
            )
          ) {
            void reader.cancel().catch(() => {});
            throw new ImgbedUploadError("read_unconfirmed");
          }
          offset += next.value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== submitted.data.byteLength) {
        throw new ImgbedUploadError("read_unconfirmed");
      }
      return reference;
    } catch {
      // The upload may have committed upstream. Do not expose its URL, replay, or try a fallback.
      throw new ImgbedUploadError("read_unconfirmed");
    }
  };
}

import { useEffect, useRef, useState } from "react";

const supported = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"];
const maximum = 8 * 1024 * 1024;
const mediaId = /^[a-f0-9]{64}$/;

type MediaUploadResult = {
  data: { id: string; visible: number };
  duplicate: boolean;
};

export default function DraftImageUpload({
  request,
  csrf,
  onUnauthorized,
  onAttach,
}: {
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
  csrf: string;
  onUnauthorized: () => void;
  onAttach?: (reference: string) => boolean;
}) {
  const inFlight = useRef<AbortController | null>(null);
  const attach = useRef(onAttach);
  attach.current = onAttach;
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  const [status, setStatus] = useState({ message: "", error: false });

  useEffect(() => {
    return () => inFlight.current?.abort();
  }, []);

  async function upload(file: File) {
    if (inFlight.current) return;
    setPreview("");
    if (!supported.includes(file.type) || file.size < 1 || file.size > maximum) {
      setStatus({ message: "请选择不超过 8 MiB 的 JPEG、PNG、WebP、AVIF 或 GIF。", error: true });
      return;
    }

    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setStatus({ message: "正在上传到私有媒体库…", error: false });
    try {
      const result = await request<MediaUploadResult>("/media", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": file.type,
          "x-media-label": encodeURIComponent([...file.name].slice(0, 110).join("")),
          "x-csrf-token": csrf,
        },
        body: file,
      });
      const id = result?.data?.id;
      const visible = result?.data?.visible;
      const duplicate = result?.duplicate;
      if (
        typeof id !== "string" ||
        !mediaId.test(id) ||
        (visible !== 0 && visible !== 1) ||
        typeof duplicate !== "boolean" ||
        (!duplicate && visible !== 0)
      ) {
        setStatus({ message: "无法确认图片的私有状态，请先到媒体库核对。", error: true });
        return;
      }
      setPreview("/api/v1/admin/media/" + id + "/preview");
      if (attach.current?.("server-image-" + id)) {
        setStatus({ message: "已附到当前草稿，请保存。发布前不会通过内容链接公开。", error: false });
        return;
      }
      setStatus({
        message: duplicate
          ? visible === 1
            ? "媒体库已有同一张公开图片，未更改它。"
            : "已复用媒体库中的私有图片。"
          : "已存入私有媒体库，未加入或发布草稿。",
        error: false,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof Error && "status" in error && error.status === 401) {
        onUnauthorized();
        return;
      }
      setStatus({ message: "未能确认上传结果，请先到媒体库核对。未自动重试。", error: true });
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <fieldset aria-label="草稿图片暂存" className="upload-zone">
      <legend>草稿图片暂存</legend>
      <label>
        选择一张图片上传
        <input
          type="file"
          accept={supported.join(",")}
          disabled={busy || !csrf}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </label>
      <p>{onAttach ? "上传到本站媒体库并添加到本条内容；保存草稿不会公开图片。" : "上传后只存媒体库，不自动修改草稿或公开图片。"}</p>
      <div aria-live="polite" className={status.error ? "error" : undefined}>
        {status.message}
      </div>
      {preview && <img className="media-preview" src={preview} alt="媒体库图片预览" />}
    </fieldset>
  );
}

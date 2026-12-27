import { useEffect, useState } from "react";
import type { DragEvent, ClipboardEvent } from "react";

type Media = {
  id: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  label: string;
  alt: string;
  description: string;
  category: string;
  visible: number;
  createdAt: number;
};
const allowed = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
];
const MB = 1024 * 1024;
const bytes = (n: number) =>
  n >= MB ? `${(n / MB).toFixed(1)} MiB` : `${(n / 1024).toFixed(1)} KiB`;

export default function MediaLibrary({
  request,
  csrf,
  onUnauthorized,
}: {
  request: <T>(url: string, request?: RequestInit) => Promise<T>;
  csrf: string;
  onUnauthorized: () => void;
}) {
  const [rows, setRows] = useState<Media[]>([]);
  const [selected, setSelected] = useState<Media | null>(null);
  const [draft, setDraft] = useState({
    label: "",
    alt: "",
    description: "",
    category: "",
  });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ message: "", error: false });
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [counter, refresh] = useState(0);
  function problem(error: unknown) {
    if (error instanceof Error && "status" in error && error.status === 401)
      onUnauthorized();
    setStatus({
      message: error instanceof Error ? error.message : "媒体操作暂不可用",
      error: true,
    });
  }
  useEffect(() => {
    let current = true;
    request<{ data: Media[]; pagination: { hasMore: boolean } }>(
      `/media?q=${encodeURIComponent(query)}&offset=${offset}`,
    )
      .then((result) => {
        if (current) {
          setRows(result.data);
          setMore(result.pagination.hasMore);
        }
      })
      .catch((error) => {
        if (current) problem(error);
      });
    return () => {
      current = false;
    };
  }, [query, offset, counter, request]);

  function edit(item: Media) {
    setSelected(item);
    setDraft({
      label: item.label,
      alt: item.alt,
      description: item.description,
      category: item.category,
    });
  }
  async function upload(files: File[]) {
    if (!files.length || busy) return;
    if (files.length > 12) {
      setStatus({ message: "请每批选择不超过 12 张图片。", error: true });
      return;
    }
    setBusy(true);
    let accepted = 0,
      duplicates = 0,
      last: Media | undefined;
    const errors: string[] = [];
    try {
      for (const [i, file] of files.entries()) {
        setStatus({
          message: `正在处理 ${i + 1}/${files.length}`,
          error: false,
        });
        if (!allowed.includes(file.type) || !file.size || file.size > 8 * MB) {
          errors.push(file.name + "（格式无效或超过 8 MiB）");
          continue;
        }
        try {
          const answer = await request<{ data: Media; duplicate: boolean }>(
            "/media",
            {
              method: "POST",
              headers: {
                "Content-Type": file.type,
                "x-media-label": encodeURIComponent(file.name.slice(0, 120)),
                "x-csrf-token": csrf,
              },
              body: file,
            },
          );
          if (answer.duplicate) duplicates++;
          else accepted++;
          last = answer.data;
        } catch (error) {
          if (
            error instanceof Error &&
            "status" in error &&
            error.status === 401
          ) {
            onUnauthorized();
            return;
          }
          errors.push(
            file.name +
              "（" +
              (error instanceof Error ? error.message : "上传失败") +
              "）",
          );
        }
      }
      if (last) edit(last);
      setOffset(0);
      refresh(counter + 1);
      setStatus({
        message:
          `已上传 ${accepted} 张，复用 ${duplicates} 张。` + errors.join("；"),
        error: errors.length > 0,
      });
    } finally {
      setBusy(false);
    }
  }
  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    void upload([...event.dataTransfer.files]);
  }
  function paste(event: ClipboardEvent<HTMLElement>) {
    const files = [...event.clipboardData.files];
    if (files.length) {
      event.preventDefault();
      void upload(files);
    }
  }
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus({ message: "", error: false });
    try {
      await task();
    } catch (error) {
      problem(error);
    } finally {
      setBusy(false);
    }
  }
  const auth = { "Content-Type": "application/json", "x-csrf-token": csrf };
  return (
    <section className="media-library" aria-label="媒体库">
      <h2>媒体库</h2>
      <div
        className="upload-zone"
        tabIndex={0}
        onDragOver={(event) => event.preventDefault()}
        onDrop={drop}
        onPaste={paste}
      >
        <label>
          上传图片
          <input
            type="file"
            disabled={busy}
            accept={allowed.join(",")}
            multiple
            onChange={(event) => {
              const list = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              void upload(list);
            }}
          />
        </label>
        <small>
          也可把图片拖入或在此区域粘贴。JPEG、PNG、WebP、AVIF、GIF，单张最多 8
          MiB。新上传默认私有。
        </small>
      </div>
      <p
        role={status.error ? "alert" : "status"}
        className={status.error ? "error" : "feedback"}
      >
        {status.message}
      </p>
      <form
        className="actions"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(search);
          setOffset(0);
        }}
      >
        <label>
          搜索媒体
          <input
            value={search}
            maxLength={120}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          搜索
        </button>
      </form>
      <div className="workspace">
        <section aria-label="图片列表">
          {rows.length ? (
            <ul>
              {rows.map((item) => (
                <li key={item.id}>
                  <button
                    disabled={busy}
                    aria-pressed={selected?.id === item.id}
                    onClick={() => edit(item)}
                  >
                    {item.label} · {item.visible ? "公开" : "私有"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>没有匹配的图片</p>
          )}
          <div className="actions">
            <button
              disabled={!offset || busy}
              onClick={() => setOffset(Math.max(0, offset - 20))}
            >
              上一页
            </button>
            <button
              disabled={!more || busy}
              onClick={() => setOffset(offset + 20)}
            >
              下一页
            </button>
          </div>
        </section>
        <section aria-label="图片详情">
          {selected ? (
            <>
              <img
                className="media-preview"
                src={`/api/v1/admin/media/${selected.id}/preview`}
                alt={selected.alt || selected.label}
              />
              <p>
                <small>
                  {selected.mime} · {selected.width} × {selected.height} ·{" "}
                  {bytes(selected.bytes)} · 公开：
                  {selected.visible ? "是" : "否"}
                </small>
              </p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void perform(async () => {
                    const answer = await request<{ data: Media }>(
                      `/media/${selected.id}`,
                      {
                        method: "PATCH",
                        headers: auth,
                        body: JSON.stringify(draft),
                      },
                    );
                    edit(answer.data);
                    refresh(counter + 1);
                    setStatus({ message: "媒体资料已保存", error: false });
                  });
                }}
              >
                <fieldset disabled={busy}>
                  <label>
                    图片名称
                    <input
                      value={draft.label}
                      required
                      maxLength={120}
                      onChange={(event) =>
                        setDraft({ ...draft, label: event.currentTarget.value })
                      }
                    />
                  </label>
                  <label>
                    替代文本
                    <input
                      value={draft.alt}
                      maxLength={240}
                      onChange={(event) =>
                        setDraft({ ...draft, alt: event.currentTarget.value })
                      }
                    />
                  </label>
                  <label>
                    分类
                    <input
                      value={draft.category}
                      maxLength={50}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          category: event.currentTarget.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    说明
                    <textarea
                      value={draft.description}
                      maxLength={1000}
                      rows={3}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          description: event.currentTarget.value,
                        })
                      }
                    />
                  </label>
                  <button type="submit">保存资料</button>
                </fieldset>
              </form>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await request(`/media/${selected.id}/visibility`, {
                        method: "PUT",
                        headers: auth,
                        body: JSON.stringify({ visible: !selected.visible }),
                      });
                      setSelected({
                        ...selected,
                        visible: Number(!selected.visible),
                      });
                      refresh(counter + 1);
                      setStatus({
                        message: selected.visible
                          ? "已转为私有"
                          : "已生成公开图片地址",
                        error: false,
                      });
                    })
                  }
                >
                  {selected.visible ? "转为私有" : "公开图片"}
                </button>
                {selected.visible === 1 &&
                  [false, true].map((markdown) => (
                    <button
                      key={String(markdown)}
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          const link =
                            location.origin + "/api/v1/media/" + selected.id;
                          const alt = (selected.alt || selected.label).replace(
                            /[\\[\\]\\n\\r]/g,
                            " ",
                          );
                          await navigator.clipboard.writeText(
                            markdown ? `![${alt}](${link})` : link,
                          );
                          setStatus({
                            message: markdown
                              ? "已复制 Markdown"
                              : "已复制链接",
                            error: false,
                          });
                        })
                      }
                    >
                      {markdown ? "复制 Markdown" : "复制链接"}
                    </button>
                  ))}
              </div>
            </>
          ) : (
            <p>选择图片后可预览、编辑资料和管理公开状态。</p>
          )}
        </section>
      </div>
    </section>
  );
}

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdminReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";
import { disabledReleaseStatus } from "../../../src/lib/admin-overview-contract.ts";

const STATUS_FORMAT = 1;
const RELEASE_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const SOURCE_COMMIT = /^[0-9a-f]{40}$/;
const CONTENT_REVISION = /^[0-9a-f]{64}$/;
const BUILT_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DEFAULT_KEEP = 5;
const MAX_ERROR = 500;
const MAX_REASON = 64;
const MAX_STATUS_BYTES = 16 * 1024;
const MAX_STDOUT = 64 * 1024;
const MAX_STDERR = 16 * 1024;

export class ReleaseError extends Error {}

export interface ReleaseConfig {
  enabled: boolean;
  database: string;
  mediaDir: string;
  releaseRoot: string | null;
  sourceRoot: string;
  statusFile: string;
  keep: number;
  python: string;
  node: string;
  env: NodeJS.ProcessEnv;
}

export interface ReleaseRequest {
  database: string;
  mediaDir: string;
  releaseRoot: string;
  sourceRoot: string;
  mode: "production";
  keep: number;
  python: string;
  node: string;
  env: NodeJS.ProcessEnv;
  reason: string;
}

export interface ReleaseOutcome {
  status: "published";
  releaseId: string;
  previous: string | null;
  sourceCommit: string;
  contentRevision: string;
  builtAt: string;
}

export type ReleaseRunner = (
  request: ReleaseRequest,
  signal: AbortSignal,
) => Promise<ReleaseOutcome>;

export interface ReleaseManager {
  readonly enabled: boolean;
  protectWithdrawal?(): () => void;
  trigger(reason: string): AdminReleaseStatus;
  retry(): AdminReleaseStatus;
  status(): AdminReleaseStatus;
  close(): Promise<void>;
}

export interface ReleaseDependencies {
  runner?: ReleaseRunner;
  log?: (level: "info" | "error", message: string) => void;
}

function absoluteNoParent(raw: string, label: string): string {
  const value = raw.trim();
  if (
    !isAbsolute(value) ||
    value === resolve(value, "/") ||
    value.split(/[\\/]/).includes("..")
  )
    throw new Error(`${label}必须是绝对路径`);
  return value;
}

function defaultSourceRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

export function releaseConfigFromEnv(
  env: NodeJS.ProcessEnv,
  options: { database: string; mediaDir: string; sourceRoot?: string },
): ReleaseConfig {
  const database = absoluteNoParent(options.database, "PORTAL_DATABASE ");
  const mediaDir = absoluteNoParent(options.mediaDir, "PORTAL_MEDIA ");
  const rawRoot = env.PORTAL_RELEASE_ROOT?.trim() ?? "";
  if (env.PORTAL_CNB_FILE !== undefined &&
      (!rawRoot || !isAbsolute(env.PORTAL_CNB_FILE) || env.PORTAL_BUILD_SSH !== undefined))
    throw new Error("CNB 需独立配置发布根和私有凭据文件，不能同时启用 SSH");
  if (env.PORTAL_BUILD_SSH !== undefined &&
      (!rawRoot || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(env.PORTAL_BUILD_SSH)))
    throw new Error("独立构建需要有效的 SSH 别名和发布根");
  const enabled = rawRoot !== "";
  const releaseRoot = enabled
    ? absoluteNoParent(rawRoot, "PORTAL_RELEASE_ROOT ")
    : null;
  const sourceRoot = absoluteNoParent(
    options.sourceRoot ?? env.PORTAL_RELEASE_SOURCE ?? defaultSourceRoot(),
    "PORTAL_RELEASE_SOURCE ",
  );
  const rawStatus =
    env.PORTAL_RELEASE_STATUS?.trim() || join(dirname(database), "release-status.json");
  const statusFile = absoluteNoParent(rawStatus, "PORTAL_RELEASE_STATUS ");
  const rawKeep = env.PORTAL_RELEASE_KEEP?.trim();
  const keep = rawKeep === undefined || rawKeep === "" ? DEFAULT_KEEP : Number(rawKeep);
  if (
    (rawKeep !== undefined &&
      rawKeep !== "" &&
      !/^\d+$/.test(rawKeep)) ||
    !Number.isSafeInteger(keep) ||
    keep < 2 ||
    keep > 1000
  )
    throw new Error("PORTAL_RELEASE_KEEP 必须是 2–1000 的整数");
  const python = env.PORTAL_RELEASE_PYTHON?.trim() || "python3";
  const node = env.PORTAL_RELEASE_NODE?.trim() || process.execPath;
  return {
    enabled,
    database,
    mediaDir,
    releaseRoot,
    sourceRoot,
    statusFile,
    keep,
    python,
    node,
    env: { ...env },
  };
}

function idleStatus(): AdminReleaseStatus {
  return { ...disabledReleaseStatus(), enabled: true, state: "idle" };
}

function nullablePattern(
  value: unknown,
  pattern: RegExp,
  label: string,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !pattern.test(value))
    throw new ReleaseError(`发布状态字段无效：${label}`);
  return value;
}

function nullableTime(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new ReleaseError(`发布状态字段无效：${label}`);
  return value as number;
}

function nullableText(
  value: unknown,
  max: number,
  label: string,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !value || value.length > max)
    throw new ReleaseError(`发布状态字段无效：${label}`);
  return value;
}

function readPersistedStatus(statusFile: string): {
  status: AdminReleaseStatus;
  dirty: boolean;
} {
  let raw: string;
  try {
    raw = readFileSync(statusFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { status: idleStatus(), dirty: false };
    return {
      status: {
        ...idleStatus(),
        state: "failed",
        error: "发布状态文件不可读取，已忽略旧记录",
      },
      dirty: true,
    };
  }
  try {
    if (Buffer.byteLength(raw, "utf8") > MAX_STATUS_BYTES)
      throw new ReleaseError("发布状态文件超出限制");
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new ReleaseError("发布状态文件结构无效");
    const record = data as Record<string, unknown>;
    if (
      record.format !== STATUS_FORMAT ||
      !["idle", "running", "ready", "failed"].includes(String(record.state)) ||
      typeof record.queued !== "boolean"
    )
      throw new ReleaseError("发布状态文件结构无效");
    const builtAt = nullableText(record.builtAt, 40, "builtAt");
    if (builtAt !== null && !BUILT_AT.test(builtAt))
      throw new ReleaseError("发布状态字段无效：builtAt");
    const status: AdminReleaseStatus = {
      enabled: true,
      state: record.state as AdminReleaseStatus["state"],
      queued: false,
      reason: nullableText(record.reason, MAX_REASON, "reason"),
      releaseId: nullablePattern(record.releaseId, RELEASE_ID, "releaseId"),
      previousReleaseId: nullablePattern(
        record.previousReleaseId,
        RELEASE_ID,
        "previousReleaseId",
      ),
      sourceCommit: nullablePattern(
        record.sourceCommit,
        SOURCE_COMMIT,
        "sourceCommit",
      ),
      contentRevision: nullablePattern(
        record.contentRevision,
        CONTENT_REVISION,
        "contentRevision",
      ),
      builtAt,
      startedAt: nullableTime(record.startedAt, "startedAt"),
      finishedAt: nullableTime(record.finishedAt, "finishedAt"),
      error: nullableText(record.error, MAX_ERROR, "error"),
    };
    if (
      status.state === "ready" &&
      (!status.releaseId ||
        !status.sourceCommit ||
        !status.contentRevision ||
        !status.builtAt)
    )
      throw new ReleaseError("发布状态缺少最近成功版本");
    const normalizedQueued = record.queued === true;
    if (status.state === "running") {
      return {
        status: {
          ...status,
          state: "failed",
          finishedAt: status.finishedAt ?? Date.now(),
          error: "上次本机重建在服务停止时中断，请重新构建",
        },
        dirty: true,
      };
    }
    return { status, dirty: normalizedQueued };
  } catch {
    return {
      status: {
        ...idleStatus(),
        state: "failed",
        error: "发布状态文件不可读取，已忽略旧记录",
      },
      dirty: true,
    };
  }
}

export function parseReleaseOutcome(value: unknown): ReleaseOutcome {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ReleaseError("本机重建返回了无效结果");
  const record = value as Record<string, unknown>;
  const releaseId = nullablePattern(record.releaseId, RELEASE_ID, "releaseId");
  const previous = nullablePattern(record.previous, RELEASE_ID, "previous");
  const sourceCommit = nullablePattern(
    record.sourceCommit,
    SOURCE_COMMIT,
    "sourceCommit",
  );
  const contentRevision = nullablePattern(
    record.contentRevision,
    CONTENT_REVISION,
    "contentRevision",
  );
  const builtAt = nullableText(record.builtAt, 40, "builtAt");
  if (
    record.status !== "published" ||
    !releaseId ||
    !sourceCommit ||
    !contentRevision ||
    !builtAt ||
    !BUILT_AT.test(builtAt) ||
    releaseId.includes("..") ||
    previous?.includes("..")
  )
    throw new ReleaseError("本机重建返回了无效结果");
  return {
    status: "published",
    releaseId,
    previous,
    sourceCommit,
    contentRevision,
    builtAt,
  };
}

function safeError(error: unknown): string {
  if (error instanceof ReleaseError) return error.message.slice(0, MAX_ERROR);
  if (error instanceof Error && error.name === "AbortError")
    return "本机重建已中断";
  if (error instanceof Error && error.message)
    return error.message.replace(/\s+/g, " ").slice(0, MAX_ERROR);
  return "本机重建未能完成，请检查服务日志";
}

function normalizedReason(reason: string): string {
  const value =
    typeof reason === "string"
      ? reason.trim().replace(/\s+/g, " ").slice(0, MAX_REASON)
      : "";
  return value || "manual";
}

/**
 * 默认在源码目录运行 scripts/live_release.py，只从最后一行 stdout 读取结果。
 * 只负责单次构建；失败不会切换线上指针。
 */
export function runLiveRelease(
  request: ReleaseRequest,
  signal: AbortSignal,
): Promise<ReleaseOutcome> {
  return new Promise((resolveOutcome, rejectOutcome) => {
    const script = join(request.sourceRoot, "scripts", "live_release.py");
    if (!isAbsolute(script)) {
      rejectOutcome(new ReleaseError("重建脚本路径无效"));
      return;
    }
    const args = [
      script,
      "publish",
      "--database",
      request.database,
      "--media-dir",
      request.mediaDir,
      "--release-root",
      request.releaseRoot,
      "--mode",
      request.mode,
      "--node",
      request.node,
      "--keep",
      String(request.keep),
    ];
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(request.python, args, {
        cwd: request.sourceRoot,
        env: {
          ...request.env,
          PYTHONIOENCODING: "utf-8",
          PYTHONUTF8: "1",
          PYTHONDONTWRITEBYTECODE: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      rejectOutcome(new ReleaseError("无法启动本机重建进程"));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      action();
    };
    const onAbort = () => {
      child.kill();
      finish(() => rejectOutcome(new ReleaseError("服务已停止，重建中断")));
    };
    if (signal.aborted) {
      child.kill();
      finish(() => rejectOutcome(new ReleaseError("服务已停止，重建中断")));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_STDOUT);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish(() =>
        rejectOutcome(
          new ReleaseError(
            error.code === "ENOENT"
              ? "找不到 Python 或重建脚本"
              : "无法启动本机重建进程",
          ),
        ),
      );
    });
    child.on("close", (code) => {
      if (settled) return;
      const line = stdout
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean)
        .at(-1);
      let payload: Record<string, unknown> | null = null;
      if (line) {
        try {
          const parsed = JSON.parse(line) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            payload = parsed as Record<string, unknown>;
        } catch {
          payload = null;
        }
      }
      if (code === 0 && payload?.status === "published") {
        try {
          const outcome = parseReleaseOutcome(payload);
          finish(() => resolveOutcome(outcome));
        } catch (error) {
          finish(() => rejectOutcome(error));
        }
        return;
      }
      if (typeof payload?.error === "string" && payload.error.trim()) {
        const message = payload.error
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, MAX_ERROR);
        finish(() => rejectOutcome(new ReleaseError(message)));
        return;
      }
      void stderr;
      finish(() =>
        rejectOutcome(
          new ReleaseError(
            code === null
              ? "本机重建被信号中断"
              : `本机重建进程失败（退出码 ${code}）`,
          ),
        ),
      );
    });
  });
}

export function makeReleaseManager(
  config: ReleaseConfig,
  dependencies: ReleaseDependencies = {},
): ReleaseManager {
  if (!config.enabled || !config.releaseRoot) {
    const disabled = disabledReleaseStatus();
    return {
      enabled: false,
      trigger: () => ({ ...disabled }),
      retry: () => ({ ...disabled }),
      status: () => ({ ...disabled }),
      close: async () => {},
    };
  }
  const releaseRoot = config.releaseRoot;
  const cnb = Boolean(config.env.PORTAL_CNB_FILE);
  const remote = cnb || Boolean(config.env.PORTAL_BUILD_SSH);
  const hold = join(releaseRoot, ".withdraw-pending");
  let attempts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const runner = dependencies.runner ?? runLiveRelease;
  const log = dependencies.log;
  let loaded = readPersistedStatus(config.statusFile);
  let status: AdminReleaseStatus = { ...loaded.status, enabled: true };
  let active: Promise<void> | null = null;
  let activeAbort: AbortController | null = null;
  let pendingReason: string | null = null;
  let closed = false;
  let closing: Promise<void> | null = null;

  function persist() {
    const payload = {
      format: STATUS_FORMAT,
      state: status.state,
      queued: status.queued,
      reason: status.reason,
      releaseId: status.releaseId,
      previousReleaseId: status.previousReleaseId,
      sourceCommit: status.sourceCommit,
      contentRevision: status.contentRevision,
      builtAt: status.builtAt,
      startedAt: status.startedAt,
      finishedAt: status.finishedAt,
      error: status.error,
    };
    const temp = `${config.statusFile}.${process.pid}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(config.statusFile), { recursive: true, mode: 0o700 });
      const fd = openSync(temp, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify(payload, null, 2) + "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, config.statusFile);
    } catch {
      try {
        unlinkSync(temp);
      } catch {
        // 临时文件可能尚未创建或已经改名。
      }
      log?.("error", "无法写入静态重建状态文件");
    }
  }

  if (loaded.dirty) persist();

  function applySuccess(outcome: ReleaseOutcome) {
    status = {
      ...status,
      enabled: true,
      state: "ready",
      queued: pendingReason !== null && !closed,
      reason: status.reason,
      error: null,
      releaseId: outcome.releaseId,
      previousReleaseId: outcome.previous,
      sourceCommit: outcome.sourceCommit,
      contentRevision: outcome.contentRevision,
      builtAt: outcome.builtAt,
      finishedAt: Date.now(),
    };
  }

  function startRun(reason: string) {
    if (closed) return;
    status = {
      ...status,
      enabled: true,
      state: "running",
      queued: false,
      reason,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    pendingReason = null;
    persist();
    const controller = new AbortController();
    activeAbort = controller;
    const request: ReleaseRequest = {
      database: config.database,
      mediaDir: config.mediaDir,
      releaseRoot,
      sourceRoot: config.sourceRoot,
      mode: "production",
      keep: config.keep,
      python: config.python,
      node: config.node,
      env: config.env,
      reason,
    };
    let operation: Promise<ReleaseOutcome>;
    try {
      operation = Promise.resolve(runner(request, controller.signal));
    } catch (error) {
      operation = Promise.reject(error);
    }
    const run = (async () => {
      let outcome: ReleaseOutcome | null = null;
      let failure: unknown = null;
      try {
        const published = parseReleaseOutcome(await operation);
        if (remote && !closed && pendingReason === null) {
          try {
            unlinkSync(hold);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        outcome = published;
        attempts = 0;
      } catch (error) {
        failure = error;
      }
      if (activeAbort === controller) activeAbort = null;
      if (closed) {
        if (outcome) {
          applySuccess(outcome);
          log?.("info", `静态重建完成：${outcome.releaseId}`);
        } else {
          const error = safeError(failure);
          status = {
            ...status,
            state: "failed",
            queued: false,
            error,
            finishedAt: Date.now(),
          };
          log?.("error", `静态重建失败：${error}`);
        }
        active = null;
        persist();
        return;
      }
      if (outcome) {
        applySuccess(outcome);
        log?.("info", `静态重建完成：${outcome.releaseId}`);
      } else {
        const error = safeError(failure);
        status = {
          ...status,
          state: "failed",
          queued: pendingReason !== null,
          error,
          finishedAt: Date.now(),
        };
        log?.("error", `静态重建失败：${error}`);
      }
      if (remote && !outcome && pendingReason === null) {
        const delay = cnb && status.error?.includes("CNB 暂停")
          ? 1_800_000
          : Math.min(300_000, (cnb ? 30_000 : 5000) * 2 ** Math.min(attempts++, 6));
        status.queued = true;
        retryTimer = setTimeout(() => trigger("auto-retry"), delay);
        retryTimer.unref();
      }
      persist();
      if (pendingReason !== null) {
        const next = pendingReason;
        pendingReason = null;
        startRun(next);
      } else {
        active = null;
      }
    })();
    active = run;
  }

  function current(): AdminReleaseStatus {
    if (cnb) {
      try {
        const ledger = JSON.parse(readFileSync(join(releaseRoot!, ".cnb-ledger.json"), "utf8"));
        return { ...status, cnb: {
          spent: Number(ledger.spent), left: Number(ledger.left),
          month: String(ledger.month), sn: String(ledger.job?.sn ?? ledger.last ?? ""),
        }};
      } catch { /* no confirmed quota yet */ }
    }
    return { ...status, enabled: true };
  }

  function trigger(reason: string): AdminReleaseStatus {
    if (closed) return current();
    clearTimeout(retryTimer);
    if (remote && (reason === "withdraw" || reason === "deleteDraft")) {
      try {
        closeSync(openSync(hold, "a", 0o600));
      } catch {
        log?.("error", "无法设置撤回保护，需立即隔离旧页面");
      }
    }
    const normalized = normalizedReason(reason);
    if (active) {
      pendingReason = normalized;
      if (!status.queued) {
        status = { ...status, queued: true };
        persist();
      }
      return current();
    }
    if (cnb && !["auto-retry", "retry"].includes(normalized)) {
      status = { ...status, queued: true, state: "idle", reason: normalized };
      persist();
      retryTimer = setTimeout(() => startRun(normalized), 30_000);
      retryTimer.unref();
    } else startRun(normalized);
    return current();
  }

  return {
    enabled: true,
    protectWithdrawal() {
      if (!remote) return () => {};
      try {
        const fd = openSync(hold, "wx", 0o600);
        try { fsyncSync(fd); } finally { closeSync(fd); }
        return () => unlinkSync(hold);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return () => {};
        throw new ReleaseError("无法启用旧页面保护，未执行撤回");
      }
    },
    trigger,
    retry: () => trigger("retry"),
    status: current,
    close: () => {
      if (closing) return closing;
      closed = true;
      clearTimeout(retryTimer);
      pendingReason = null;
      if (status.queued) {
        status = { ...status, queued: false };
        persist();
      }
      activeAbort?.abort();
      const running = active;
      closing = (async () => {
        if (running) await running.catch(() => {});
      })();
      return closing;
    },
  };
}

export function sweepWithRelease(
  sweep: () => { published: number; stale: number },
  release: Pick<ReleaseManager, "trigger"> | undefined,
): { published: number; stale: number } {
  const result = sweep();
  if (result.published > 0) release?.trigger("schedule");
  return result;
}

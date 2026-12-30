import { dirname, join } from "node:path";
import { makeLocalMedia } from "./media.ts";
import { openStore } from "./db.ts";
import { makeApp } from "./app.ts";
import {
  makeReleaseManager,
  releaseConfigFromEnv,
  sweepWithRelease,
} from "./release.ts";
import type { ReleaseManager } from "./release.ts";

const path = process.env.PORTAL_DATABASE;
const origin = process.env.PORTAL_ORIGIN;
const port = Number(process.env.PORTAL_PORT ?? "18460");
if (
  !path ||
  path === ":memory:" ||
  !origin ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
)
  throw new Error("请配置数据库绝对路径、浏览器同源地址与非特权端口");
const mediaPath = process.env.PORTAL_MEDIA ?? join(dirname(path), "media");
const store = openStore(path);
let release: ReleaseManager | undefined;
try {
  let logRelease: (level: "info" | "error", message: string) => void = () => {};
  release = makeReleaseManager(
    releaseConfigFromEnv(process.env, {
      database: path,
      mediaDir: mediaPath,
    }),
    {
      log: (level, message) => logRelease(level, message),
    },
  );
  const app = await makeApp({
    store,
    origin,
    log: true,
    localProxy: process.env.PORTAL_LOCAL_PROXY === "1",
    localMedia: await makeLocalMedia(mediaPath),
    release,
  });
  logRelease = (level, message) => {
    if (level === "error") app.log.error(message);
    else app.log.info(message);
  };
  let worker: ReturnType<typeof setInterval> | undefined;
  app.addHook("onClose", async () => {
    if (worker) clearInterval(worker);
    await release?.close();
    store.close();
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.once(signal, () => {
      void app.close().catch(() => {
        process.exitCode = 1;
      });
    });
  await app.listen({ host: "127.0.0.1", port });
  const sweep = () => {
    try {
      sweepWithRelease(() => store.schedule.sweep(Date.now()), release);
    } catch {
      app.log.error("处理定时发布队列失败；等待数据库恢复");
    }
  };
  if (process.env.PORTAL_BUILD_SSH || process.env.PORTAL_CNB_FILE) release.trigger("startup");
  sweep();
  worker = setInterval(sweep, 15_000).unref();
} catch (error) {
  await release?.close().catch(() => {});
  store.close();
  throw error;
}

import { dirname, join } from "node:path";
import { makeLocalMedia } from "./media.ts";
import { openStore } from "./db.ts";
import { makeApp } from "./app.ts";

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
const store = openStore(path);
try {
  const app = await makeApp({
    store,
    origin,
    log: true,
    localMedia: await makeLocalMedia(
      process.env.PORTAL_MEDIA ?? join(dirname(path), "media"),
    ),
  });
  let worker: ReturnType<typeof setInterval> | undefined;
  app.addHook("onClose", () => {
    if (worker) clearInterval(worker);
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
      store.schedule.sweep(Date.now());
    } catch {
      app.log.error("处理定时发布队列失败；等待数据库恢复");
    }
  };
  sweep();
  worker = setInterval(sweep, 15_000).unref();
} catch (error) {
  store.close();
  throw error;
}

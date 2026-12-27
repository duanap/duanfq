import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { stdin, stdout } from "node:process";
import { openStore } from "./db.ts";
import { hashPassword, usernameValid } from "./auth.ts";

// 只接受本机终端隐藏输入，不从环境、参数或日志保存明文口令。
const path = process.env.PORTAL_DATABASE;
if (!path || !stdin.isTTY || !stdout.isTTY)
  throw new Error("请在本机终端设置 PORTAL_DATABASE 后运行");
const io = createInterface({
  input: stdin,
  output: new Writable({
    write(_chunk, _enc, next) {
      next();
    },
  }),
  terminal: true,
});
const username = (process.argv[2] ?? "").trim().toLowerCase();
if (!usernameValid(username)) {
  io.close();
  throw new Error("请用参数提供 3–32 位用户名");
}
const db = openStore(path);
try {
  stdout.write("管理员口令（不显示）：");
  const password = await io.question("");
  stdout.write("\n再次输入：");
  const repeated = await io.question("");
  stdout.write("\n");
  if (password !== repeated) throw new Error("两次口令不一致");
  db.createFirstAdmin(username, await hashPassword(password));
  stdout.write("管理员已建立。\n");
} finally {
  io.close();
  db.close();
}

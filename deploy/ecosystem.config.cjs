const path = require("node:path");
const root = process.env.PORTAL_RELEASE_SOURCE || "/srv/portal/app";
module.exports = {
  apps: [{
    name: "duanfq-portal",
    cwd: path.join(root, "apps/api"),
    script: "src/server.ts",
    interpreter: process.env.PORTAL_RELEASE_NODE || "/srv/portal/runtime/node/bin/node",
    node_args: "--env-file=/srv/portal/config/api.env",
    uid: "portal",
    gid: "portal",
    instances: 1,
    exec_mode: "fork",
    watch: false,
    kill_timeout: 120000,
    restart_delay: 3000,
  }],
};

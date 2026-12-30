"""Single-publisher CNB quota gate. Caller holds the per-release-root lock."""
from datetime import datetime, timezone, timedelta
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import time
from blog_publish import PublishError
from cnb_assets import API, Assets, http, SLUG
from lifecycle_publish import PRIVATE_INPUT_NAMES
from remote_build import MAX_INPUT, send_tree, receive_tree

CAP = 20 * 3600
FLOOR = 20 * 3600
RESERVE = 2 * 600  # 5-minute job plus an equal allowance for runner overhead
GIB = 1 << 30


def month():
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y%m")


def gate(quota, usage, spent):
    left = {}
    for key in ("ci_in_sec", "git_in_byte", "object_in_byte"):
        item = quota[key]
        free, total = item["free"], item["total"]
        used, frozen = usage[key], usage.get("freeze_" + key, 0)
        if any(type(v) is not int or v < 0 for v in (free, total, used, frozen)) or total != free:
            raise PublishError("CNB 暂停：无法确认仅免费额度")
        left[key] = free - used - frozen
    if min(left["git_in_byte"], left["object_in_byte"]) < GIB:
        raise PublishError("CNB 暂停：存储保护线")
    if left["ci_in_sec"] < FLOOR + RESERVE or spent + RESERVE > CAP:
        raise PublishError("CNB 暂停：组织预留或项目月限额")
    return left["ci_in_sec"]


def save(path, state):
    tmp = path.with_name(".ledger-" + secrets.token_hex(8))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump(state, stream, allow_nan=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def credentials():
    from live_release import ops
    path = ops.existing(os.environ["PORTAL_CNB_FILE"], directory=False)
    if path.stat().st_mode & 0o077:
        raise PublishError("CNB 暂停：凭据文件必须为私有")
    cfg = json.loads(path.read_text())
    if cfg.get("freeOnly") is not True or cfg["repo"] != "duanfq/duanfq":
        raise PublishError("CNB 暂停：未确认免费模式")
    info = http("GET", API + "/" + cfg["repo"], cfg["assetToken"])
    if info.get("visibility_level") != "Private":
        raise PublishError("CNB 暂停：未确认私有仓库")
    return cfg


def dispatch(root, inputs, manifest, rendered):
    try:
        return run(root, inputs, manifest, rendered, credentials())
    except PublishError:
        raise
    except Exception as error:
        raise PublishError("CNB 暂停：接口、凭据或交付校验异常 " + type(error).__name__) from None


def run(root, inputs, manifest, rendered, cfg):
    repo = cfg["repo"]
    org = repo.split("/")[0]
    url = f"{API}/{repo}/-/build"
    path = root / ".cnb-ledger.json"
    current = month()
    state = json.loads(path.read_text()) if path.exists() else {}
    if state.get("month") != current and not state.get("job"):
        state = dict(month=current, spent=0, attempts={})
    signature = manifest["sourceCommit"] + "-" + manifest["contentRevision"]
    job = state.get("job")
    if not job:
        if state["attempts"].get(signature, 0) >= 3:
            raise PublishError("CNB 暂停：本内容本月已连续失败三次")
        quota, usage = [http("GET", f"{API}/{org}/-/charge/{k}", cfg["quotaToken"])
                        for k in ("quota", "volume")]
        state["left"] = max(0, quota["ci_in_sec"]["free"] - usage["ci_in_sec"] - usage.get("freeze_ci_in_sec", 0))
        save(path, state)
        gate(quota, usage, state["spent"])
        if month() != current:
            raise PublishError("CNB 暂停：跨月重新确认")
        job = dict(id=secrets.token_hex(16), issued=int(time.time()), meta=manifest,
                   signature=signature, repo=repo)
        assets = Assets(repo, manifest["sourceCommit"], job["id"], cfg["assetToken"], cfg["key"])
        stream = io.BytesIO()
        send_tree(stream, inputs, PRIVATE_INPUT_NAMES, manifest, MAX_INPUT)
        assets.upload("input", stream.getvalue())
        state["job"] = job
        state["spent"] += RESERVE
        state["attempts"][signature] = state["attempts"].get(signature, 0) + 1
        save(path, state)  # persist BEFORE non-idempotent POST
        result = http("POST", url + "/start", cfg["buildToken"], {
            "branch": "main", "sha": manifest["sourceCommit"], "event": "api_trigger_portal",
            "sync": "false", "title": "portal-" + job["id"],
            "env": {"PORTAL_JOB": job["id"], "PORTAL_ISSUED": str(job["issued"])}})
        if result.get("success") is not True or not result.get("sn"):
            raise PublishError("CNB 暂停：触发结果不确定，不重复扣量")
        job["sn"] = result["sn"]
        save(path, state)
    if job["repo"] == repo and not job.get("sn"):
        title = "portal-" + job["id"]
        history = http("GET", url + "/logs?title=" + title + "&event=api_trigger_portal", cfg["buildToken"])
        found = [item for item in history["data"] if item["title"] == title
                 and item["sha"] == job["meta"]["sourceCommit"] and item["event"] == "api_trigger_portal"]
        if len(found) == 1:
            job["sn"] = found[0]["sn"]
            save(path, state)
    if job["repo"] != repo or not re.fullmatch(r"[A-Za-z0-9_-]+", job.get("sn","")):
        raise PublishError("CNB 暂停：未确认任务编号，禁止重复触发")
    meta = job["meta"]
    assets = Assets(repo, meta["sourceCommit"], job["id"], cfg["assetToken"], cfg["key"])
    for _ in range(60):
        report = http("GET", url + "/status/" + job["sn"], cfg["buildToken"])
        status = report["status"]
        if status in ("success", "error", "failed", "canceled", "cancelled", "timeout"):
            break
        time.sleep(5)
    else:
        raise PublishError("CNB 等待：任务仍在运行，将继续查询原任务")
    pipelines = list(report["pipelinesStatus"].values())
    actual = sum(max(math.ceil(p["metricCoreHours"] * 3600),
                     math.ceil(p["metricDuration"] * 2 / 1000)) for p in pipelines)
    if not 0 < actual:
        actual = RESERVE
    state["spent"] += actual - RESERVE
    state.update(last=job["sn"], lastSeconds=actual, result=status)
    try:
        if status != "success" or len(pipelines) != 1 or pipelines[0]["status"] != "success":
            raise PublishError("CNB 构建失败")
        if signature != job["signature"]:
            raise PublishError("CNB 旧任务已结束，等待最新内容")
        receive_tree(io.BytesIO(assets.download("output")), rendered, meta)
        state["delivered"] = signature
        return meta
    finally:
        state.pop("job")
        save(path, state)
        for kind in ("input","output"):
            try:
                assets.delete(kind)
            except Exception:
                pass  # TTL remains active

def confirmed(root):
    path = root / ".cnb-ledger.json"
    state = json.loads(path.read_text())
    state["attempts"].pop(state.pop("delivered"), None)
    save(path, state)

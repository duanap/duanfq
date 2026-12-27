"""验证真实 Astro 在演示、预览与生产参数错配时不会输出候选。"""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def main():
    package = ROOT / "node_modules/astro"
    entry = json.loads((package / "package.json").read_text(encoding="utf-8"))["bin"]["astro"]
    node = os.environ.get("PORTAL_TEST_NODE", "node")
    blocked = (
        ("production-no-manifest", {"PORTAL_BUILD_MODE": "production"}, "发布清单"),
        ("preview-no-manifest", {"PORTAL_BUILD_MODE": "preview"}, "发布清单"),
        ("production-independent", {"PORTAL_BUILD_MODE": "production", "PORTAL_SITE_SNAPSHOT": "not-a-file"}, "逐项覆盖"),
        ("demo-live", {"PORTAL_BUILD_MODE": "demo", "PUBLIC_PORTAL_INTERACTIONS": "1"}, "互动"),
        ("unknown-mode", {"PORTAL_BUILD_MODE": "wrong"}, "不支持的构建模式"),
    )
    safe = {key: val for key, val in os.environ.items()
            if not key.startswith(("PORTAL_", "PUBLIC_PORTAL_"))}
    safe["ASTRO_TELEMETRY_DISABLED"] = "1"
    (ROOT / "test-results").mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="strict-build-refused-", dir=ROOT / "test-results") as location:
        for label, attempt, message in blocked:
            target = Path(location) / label
            outcome = subprocess.run(
                [node, str(package / entry), "build", "--outDir", str(target)],
                cwd=ROOT, env={**safe, **attempt}, capture_output=True, encoding="utf-8",
                errors="replace", timeout=35,
            )
            assert outcome.returncode != 0, label
            assert message in outcome.stderr + outcome.stdout, label
            assert not target.exists(), label
        print("实际 Astro 拒绝 5 个错误入口，均未生成候选目录。")


if __name__ == "__main__":
    main()

"""只读复用固定图床合成回环程序，不加载任何真实凭据。"""
import argparse
from io import BytesIO
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
ALLOWED = {"SYSTEMROOT", "WINDIR", "COMSPEC", "TMP", "TEMP", "PATH", "PATHEXT",
           "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "LANG",
           "PYTHONPATH", "PYTHONUTF8", "PORTAL_PGLITE_MODULE", "PORTAL_TEST_PYTHON"}
SOURCE = ("scripts", "node-functions", "functions", "edge-functions", "ops", "src",
          "index.html", "package.json", "vite.config.ts", "tsconfig.json",
          "tsconfig.app.json", "tsconfig.node.json", "env.d.ts", "edgeone.json")


def make_launcher(source):
    mark = "  nodeApp = (await vite.ssrLoadModule('/node-functions/api/[[default]].ts')).default\n"
    assert source.count(mark) == 1
    base = source[:source.index(mark) + len(mark)]
    final = source[source.rindex("\n} finally {\n"):]
    start = "process.env.BASE_IMG_URL = 'http://127.0.0.1:' + server.address().port + '/'"
    assert base.count(start) == 1
    base = base.replace(start, "const actualLoopback = 'http://127.0.0.1:' + server.address().port + '/'\n"
                              "process.env.BASE_IMG_URL = cloudSite")
    connect = "new URL(url.pathname + url.search, process.env.BASE_IMG_URL)"
    assert base.count(connect) == 1
    base = base.replace(connect, "new URL(url.pathname + url.search, actualLoopback)")
    routes = "  if (cloudOrigin && url.origin === cloudSite) {\n"
    assert base.count(routes) == 1
    base = base.replace(routes, routes + """    if (url.pathname === '/image-records' && !url.searchParams.has('private-origin-lookup'))
      return originalFetch(new URL(url.pathname + url.search, actualLoopback), config)
""")
    boot = r"""  assert.equal(privateCnb, true)
  assert.equal(cloudOrigin, true)
  const child = spawn(process.execPath, ['--test', 'tests/makers-moment-imgbed-composite.test.mjs'], {
    cwd: process.env.PORTAL_COMPOSITE_REPO, shell: false, windowsHide: true, stdio: 'inherit',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => new Set([
      'SYSTEMROOT','WINDIR','COMSPEC','TMP','TEMP','PATH','PATHEXT','HOME','USERPROFILE',
      'LOCALAPPDATA','APPDATA','LANG','PYTHONPATH','PYTHONUTF8','PORTAL_PGLITE_MODULE','PORTAL_TEST_PYTHON',
    ]).has(key.toUpperCase()))), ASTRO_TELEMETRY_DISABLED:'1',
      PORTAL_IMG_FIXTURE_ORIGIN:cloudSite, PORTAL_IMG_FIXTURE_CONNECT:actualLoopback,
      PORTAL_IMG_FIXTURE_UPLOAD:secret },
  })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('portal composite exit ' + code)))
  })
  assert.equal(writes, 1, 'composite must write one physical synthetic object')
  assert.ok(cloudReads >= 1 && cloudLookups >= 2, 'read traversed real Cloud and Edge authority')
"""
    return base + boot + final


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--imgbed", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    args = parser.parse_args()
    imgbed = args.imgbed.resolve(strict=True)
    node = args.node.resolve(strict=True)
    deps = (imgbed / "node_modules").resolve(strict=True)
    assert (deps / "vite").is_dir()
    raw = subprocess.check_output(["git", "archive", "--format=zip", "ea9ee01", *SOURCE], cwd=imgbed)
    env = {name: value for name, value in os.environ.items() if name.upper() in ALLOWED}
    env.update(PORTAL_COMPOSITE_REPO=str(ROOT), ASTRO_TELEMETRY_DISABLED="1", PYTHONUTF8="1")
    with TemporaryDirectory(prefix="portal-imgbed-composite-") as temp:
        copy = Path(temp).resolve()
        with ZipFile(BytesIO(raw)) as archive:
            for entry in archive.infolist():
                if not (copy / entry.filename).resolve().is_relative_to(copy):
                    raise RuntimeError("超出独立图床工件的路径")
            archive.extractall(copy)
        original = (copy / "scripts/local-disaster-drill.mjs").read_text(encoding="utf-8")
        launcher = copy / "scripts/portal-moment-composite.mjs"
        launcher.write_text(make_launcher(original), encoding="utf-8")
        link = copy / "node_modules"
        subprocess.run([str(node), "-e",
                        "require('node:fs').symlinkSync(process.argv[1],process.argv[2],'junction')",
                        str(deps), str(link)], cwd=copy, env=env, check=True)
        try:
            subprocess.run([str(node), str(launcher), "--private-cnb", "--cloud-origin"],
                           cwd=copy, env=env, check=True, timeout=190)
        finally:
            if os.name == "nt":
                link.rmdir()
            else:
                link.unlink()


if __name__ == "__main__":
    main()

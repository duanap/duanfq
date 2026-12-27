"""生成可独立复核的阶段检查点。不是正式部署或 GitHub Release。"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile
import zipfile

ROOT=Path(__file__).resolve().parents[1]
SCRATCH=ROOT/"test-results"
MEDIA_SUFFIX={".jpg",".jpeg",".png",".gif",".svg",".avif",".webp",".mp3",".ico"}
STATIC_SUFFIX=MEDIA_SUFFIX|{".html",".xml",".txt",".json",".js",".mjs",".css",".woff",".woff2"}
REQUIRED=("index.html","404.html","sitemap.xml","works/index.html","activity/moments/index.html","activity/blog/index.html","about/index.html","links/index.html")
DENIED=re.compile(r"(?:^|/)(?:\.git|node_modules|\.venv|\.data|test-results|deliverables|secrets?|credentials?|__pycache__)(?:/|$)|(?:\.sqlite(?:3|-wal|-shm)?|\.db(?:-wal|-shm)?|\.pem|\.key|\.log|\.map)$",re.IGNORECASE)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


def safe_name(key):
    parts=PurePosixPath(key)
    if parts.is_absolute() or ".." in parts.parts or "\\" in key or DENIED.search(key):
        raise ValueError(f"不允许的交付路径：{key}")
    if any(part.startswith(".env") and part!=".env.example" for part in parts.parts):
        raise ValueError("交付禁止真实环境文件")
    return key


def walk(root,prefix=""):
    if not root.is_dir():
        raise ValueError("构建目录不存在")
    data={}
    for file in sorted(root.rglob("*")):
        if file.is_symlink():
            raise ValueError("静态包禁止跟随符号链接")
        if not file.is_file():
            continue
        key=safe_name(prefix+file.relative_to(root).as_posix())
        if file.suffix.lower() not in STATIC_SUFFIX:
            raise ValueError(f"非静态交付文件：{key}")
        data[key]=file
    return data


def zip_data(target,data):
    with zipfile.ZipFile(target,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=8) as archive:
        for key,file in sorted(data.items()):
            safe_name(key)
            record=zipfile.ZipInfo(key,date_time=(1980,1,1,0,0,0))
            record.compress_type=zipfile.ZIP_DEFLATED
            record.external_attr=0o644<<16
            archive.writestr(record,file.read_bytes())
    with zipfile.ZipFile(target) as archive:
        assert archive.testzip() is None
        assert set(archive.namelist())==set(data)
        for key,file in data.items():
            assert archive.read(key)==file.read_bytes(),key


def source_archive(target,branch):
    listed=subprocess.check_output(["git","ls-tree","-rz","--name-only",branch],cwd=ROOT).decode().split("\x00")
    for key in listed:
        if key:safe_name(key)
    subprocess.run(["git","archive","--format=zip","--output="+str(target),branch],cwd=ROOT,check=True)
    with zipfile.ZipFile(target) as archive:
        assert archive.testzip() is None
        for key in archive.namelist():safe_name(key.rstrip("/"))


def run(web,admin,target):
    actual=target.resolve()
    if actual.parent!=SCRATCH.resolve() or target.is_symlink() or actual.exists():
        raise ValueError("检查点仅允许写入 test-results 下尚不存在的独立目录")
    for folder in (web,admin):
        if folder.is_symlink() or not folder.resolve().is_relative_to(ROOT):
            raise ValueError("输入必须是当前仓库内不含符号链接的构建目录")
    status=subprocess.check_output(["git","status","--porcelain","--untracked-files=all"],cwd=ROOT)
    if status.strip():
        raise ValueError("先提交本地源代码，保证交付包可复核")
    rev=subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip()
    web_data=walk(web)
    if not all(key in web_data for key in REQUIRED):
        raise ValueError("前台静态构建缺关键页面")
    admin_data=walk(admin,"admin/")
    if "admin/index.html" not in admin_data:
        raise ValueError("后台构建缺首页")
    if set(web_data)&set(admin_data):
        raise ValueError("前后台文件发生路径冲突")
    for key in ["apps/api/package.json","pnpm-workspace.yaml","pnpm-lock.yaml","package.json"]:
        if not (ROOT/key).is_file():
            raise ValueError(f"缺少 API 依赖清单：{key}")
    api_files={file.relative_to(ROOT).as_posix():file for file in (ROOT/"apps/api/src").glob("*.ts") if not file.name.endswith(".test.ts")}
    for key in ("apps/api/package.json","apps/api/tsconfig.json","apps/admin/package.json","package.json","pnpm-lock.yaml","pnpm-workspace.yaml","docs/api.md","src/lib/site-contract.ts","src/lib/admin-overview-contract.ts"):
        api_files[key]=ROOT/key
    SCRATCH.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=SCRATCH,prefix="bundle-check-") as scratch:
        folder=Path(scratch)
        source_archive(folder/"source.zip",rev)
        zip_data(folder/"web.zip",web_data)
        zip_data(folder/"admin-static.zip",admin_data)
        zip_data(folder/"web-and-admin-static.zip",{**web_data,**admin_data})
        zip_data(folder/"api-source-and-lock.zip",api_files)
        manifest={"commit":rev,"status":"local-checkpoint-not-production","webFiles":len(web_data),"adminFiles":len(admin_data),"backendFiles":len(api_files),
            "files":{item.name:{"sha256":digest(item),"bytes":item.stat().st_size} for item in sorted(folder.iterdir())}}
        (folder/"manifest.json").write_text(json.dumps(manifest,indent=2)+"\n",encoding="utf-8")
        (folder/"SHA256SUMS.txt").write_text("".join(f"{digest(item)}  {item.name}\n" for item in sorted(folder.iterdir())),encoding="utf-8")
        actual.mkdir(exist_ok=False)
        for item in folder.iterdir(): (actual/item.name).write_bytes(item.read_bytes())
    print(json.dumps(manifest,ensure_ascii=False))


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--web",required=True,type=Path)
    parser.add_argument("--admin",required=True,type=Path)
    parser.add_argument("--out",required=True,type=Path)
    options=parser.parse_args()
    run(options.web,options.admin,options.out)

"""Linux 回环演练：用已校验的真实前台+后台静态包切换和回退。"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.request import urlopen
import zipfile

from portal_ops import VERSION_FILE, OpsError, init, release_stage, static_allowed, swap


class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,root,**kwargs):
        self.root=root
        super().__init__(*args,directory=root/"current",**kwargs)
    def log_message(self,*_):
        return
    def do_GET(self):
        if self.path=="/"+VERSION_FILE and (self.root/"current").resolve().name=="1.7.0-rc.2":
            self.send_error(503)
            return
        super().do_GET()


def unpack(source,output):
    with zipfile.ZipFile(source) as archive:
        entries=archive.infolist()
        if len(entries)>500 or sum(item.file_size for item in entries)>64*1024*1024:
            raise ValueError("压缩包超过隔离演练限制")
        seen=set()
        for entry in entries:
            if entry.is_dir() or entry.filename in seen:
                raise ValueError("组合包应只有唯一的普通文件路径")
            seen.add(entry.filename)
            static_allowed(entry.filename)
            archive.extract(entry,output)


def get(base,path):
    with urlopen(base+path,timeout=3) as response:
        assert response.status==200
        return response.read()


def run(candidate_zip,previous_front):
    with TemporaryDirectory(prefix="portal-real-artifact-rehearsal-") as scratch:
        home=Path(scratch)
        candidate=home/"candidate"
        old=home/"previous-source"
        root=home/"rehearsal"
        unpack(candidate_zip,candidate)
        copytree(previous_front,old)
        copytree(candidate/"admin",old/"admin")
        init(str(root))
        for data,version in ((old,"1.5.0-rc.1"),(candidate,"1.7.0-rc.1"),(candidate,"1.7.0-rc.2")):
            release_stage(str(root),str(data),version)
        with ThreadingHTTPServer(("127.0.0.1",0),partial(Handler,root=root)) as server:
            loop=Thread(target=server.serve_forever,daemon=True)
            loop.start()
            base=f"http://127.0.0.1:{server.server_port}"
            try:
                swap(str(root),"1.5.0-rc.1",base,None)
                before=get(base,"/")
                assert before==(old/"index.html").read_bytes()
                switched=swap(str(root),"1.7.0-rc.1",base,None)
                assert switched["previous"]=="1.5.0-rc.1"
                assert get(base,"/")== (candidate/"index.html").read_bytes()
                assert get(base,"/works/polytour/")== (candidate/"works/polytour/index.html").read_bytes()
                assert get(base,"/admin/")== (candidate/"admin/index.html").read_bytes()
                reverted=swap(str(root),None,base,None)
                assert reverted["current"]=="1.5.0-rc.1"
                assert get(base,"/")==before
                try:
                    swap(str(root),"1.7.0-rc.2",base,None)
                except OpsError:
                    assert get(base,"/")==before
                else:
                    raise AssertionError("应拒绝失败探针")
                print("真实构建包回环演练：前台、作品详情、后台入口均正常；手动回滚及失败自动恢复旧站通过。API 进程未切换。")
            finally:
                server.shutdown()
                loop.join(timeout=5)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--current-package",required=True,type=Path)
    parser.add_argument("--previous-front",required=True,type=Path)
    opts=parser.parse_args()
    run(opts.current_package,opts.previous_front)

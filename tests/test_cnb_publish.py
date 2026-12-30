import io
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"scripts"))
import cnb_publish as c
from cnb_assets import Assets
from cryptography.exceptions import InvalidTag


class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.q = {k: {"free": n, "total": n} for k,n in [
            ("ci_in_sec", 576000), ("object_in_byte",100<<30), ("git_in_byte",100<<30)]}
        self.u = dict(ci_in_sec=0,git_in_byte=0,object_in_byte=0)

    def test_boundaries(self):
        self.assertEqual(c.gate(self.q,self.u,0),576000)
        for key in self.q:
            with self.assertRaises(c.PublishError):
                c.gate(self.q, dict(self.u, **{key:self.q[key]["free"]-1}),0)
            with self.assertRaises(c.PublishError):
                c.gate({**self.q,key:{**self.q[key],"total":self.q[key]["free"]+1}},self.u,0)
        with self.assertRaises(c.PublishError):
            c.gate(self.q,dict(self.u,freeze_ci_in_sec=510000),0)
        with self.assertRaises(c.PublishError):
            c.gate(self.q,self.u,c.CAP-c.RESERVE+1)
        with self.assertRaises(KeyError):
            c.gate(self.q,{},0)

    def test_authenticated_envelope(self):
        def box(job):
            return Assets("group/repo","a"*40,job*32,"dummy","b"*64)
        sealed = box("a").seal("input", b"redacted")
        self.assertNotIn(b"redacted",sealed)
        self.assertEqual(box("a").open("input",sealed), b"redacted")
        for j,k,data in [("b","input",sealed),("a","output",sealed),("a","input",sealed[:-1])]:
            with self.assertRaises(InvalidTag):
                box(j).open(k,data)

    def test_unknown_trigger_never_posts_twice(self):
        cfg=dict(repo="group/repo",quotaToken="q",assetToken="a",buildToken="b",key="f"*64)
        meta=dict(sourceCommit="a"*40,contentRevision="b"*64)
        with TemporaryDirectory() as tmp, patch.object(c,"send_tree"), patch.object(Assets,"upload"):
            root=Path(tmp)
            def run():
                c.run(root,root,meta,root,cfg)
            with patch.object(c,"http",side_effect=[self.q,self.u,TimeoutError()]):
                with self.assertRaises(TimeoutError):
                    run()
            with patch.object(c,"http",return_value={"data":[]}) as calls:
                with self.assertRaisesRegex(c.PublishError,"禁止重复"):
                    run()
                self.assertEqual([call.args[0] for call in calls.call_args_list],["GET"])
            state=json.loads((root/".cnb-ledger.json").read_text())
            self.assertEqual(state["spent"],c.RESERVE)
            job=state["job"]
            found=dict(title="portal-"+job["id"],event="api_trigger_portal",sn="recovered",sha=meta["sourceCommit"])
            report=dict(status="error",pipelinesStatus={"p":dict(metricDuration=40000,metricCoreHours=0.03)})
            with patch.object(c,"http",side_effect=[{"data":[found]},report]),patch.object(Assets,"delete"):
                with self.assertRaisesRegex(c.PublishError,"构建失败"):
                    run()
            state=json.loads((root/".cnb-ledger.json").read_text())
            self.assertEqual(state["last"],"recovered")
            self.assertEqual(state["spent"],108)
            state["attempts"][job["signature"]]=3
            c.save(root/".cnb-ledger.json",state)
            with patch.object(c,"http") as calls, self.assertRaisesRegex(c.PublishError,"三次"):
                run()
            calls.assert_not_called()

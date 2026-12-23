"""Synthetic inputs only. Run with python3 tests/test_calendar.py."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "calendar"))
import sync
import views

NOW = sync.stamp("2026-12-23T08:30:00+08:00")
MEETING = dict(subject="周例会", itemId="example+/=", changeKey="v1", isCancelled=False,
               start="2026-12-24T09:30:00+08:00", end="2026-12-24T11:00:00+08:00",
               onlineMeetingUrl="", isOnlineMeeting=False, legacyFreeBusyStatus="Tentative",
               organizerEmail="private", requiredAttendees=["private"], body="private")


class Calendar(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "办公 库"
        (self.folder / ".obsidian").mkdir(parents=True)
        self.cfg = sync.read_json(sync.HOME / "config.example.json")
        self.cfg.update(vault=str(self.folder), cli=sys.executable)
        self.data = self.folder / "80-数据" / "日程"
        self.data.mkdir(parents=True)
        self.path = self.data / "2026-12-24.json"

    def run_sync(self, items, detail=None):
        def command(cfg, op, **kwargs):
            return items if op == "list" else detail
        with patch.object(sync, "cli", side_effect=command) as calls:
            result = sync.sync(self.cfg, self.data, NOW)
        self.lookups = sum(c.args[1] == "get" for c in calls.call_args_list)
        return result

    def test_actual_arguments_and_json(self):
        cfg = self.cfg
        call = dict(start="2026-12-21", end="2026-12-28", max=500)
        with patch("subprocess.run") as run:
            run.return_value.stdout = b"[]"
            self.assertEqual(sync.cli(cfg, "list", **call), [])
            self.assertEqual(run.call_args.args[0][1:], [
                "calendar","list","--start","2026-12-21","--end","2026-12-28","--max","500"])
            sync.cli(cfg, "get", id="example+/=")
            self.assertEqual(run.call_args.args[0][1:], [
                "calendar","get","--item-id","example+/=","--body-type","Text"])
            run.return_value.stdout = b"logged out"
            with self.assertRaises(sync.SyncError):
                sync.cli(cfg, "list", **call)

    def test_subprocess(self):
        # Stand-in for an installed local CLI, including paths containing whitespace.
        stub = self.folder / "example.py"
        stub.write_text("import json,sys\nprint(json.dumps("+repr([MEETING])+"))\n", encoding="utf8")
        self.cfg["listArgs"].insert(0, str(stub))
        self.cfg["detailLimit"] = 0
        cfg = self.folder / "test.json"
        sync.atomic(cfg, self.cfg)
        self.assertTrue(sync.sync(sync.load_config(cfg), self.data, NOW)["ok"])
        self.assertEqual(sync.read_json(self.path)["events"][0]["title"], "周例会")

    def test_normalization_enrichment_and_privacy(self):
        online = dict(MEETING, onlineMeetingUrl="https://example.invalid/join")
        report = self.run_sync([MEETING, MEETING], online)
        self.assertTrue(report["ok"])
        self.assertEqual((report["first"],report["last"]),("2026-12-14","2027-01-03"))
        self.assertEqual(len(list(self.data.glob("20*.json"))),21)
        self.assertNotIn("private", self.path.read_text(encoding="utf8"))
        row, = sync.read_json(self.path)["events"]
        self.assertEqual(row["status"],"tentative")
        self.assertEqual(row["meetingUrl"],online["onlineMeetingUrl"])
        self.assertEqual(self.lookups,1)
        self.run_sync([MEETING])
        self.assertEqual(self.lookups,0)
        self.assertEqual(self.run_sync([dict(MEETING,changeKey="v2")])["detailErrors"],1)
        self.assertEqual(self.lookups,1)
        self.assertEqual(sync.url("javascript:alert(1)"),"")
        self.assertEqual(sync.url("https://name:pw@example.invalid/"),"")

    def test_fail_closed_and_no_data_loss(self):
        self.run_sync([MEETING])
        old = self.path.read_bytes()
        for bad in [None, {}, [dict(MEETING,start="oops")], [dict(MEETING,isCancelled="false")]]:
            self.assertFalse(self.run_sync(bad)["ok"])
            self.assertEqual(self.path.read_bytes(),old)
        with patch.object(sync,"cli",side_effect=[[],[],sync.SyncError("timeout")]):
            result = sync.sync(self.cfg,self.data,NOW)
        self.assertEqual(result["error"],"timeout")
        self.assertEqual(result["lastSuccess"],NOW.isoformat())
        self.assertEqual(self.path.read_bytes(),old)
        self.cfg["maxResults"] = 1
        self.assertEqual(self.run_sync([MEETING])["error"],"result-limit")
        self.assertEqual(self.path.read_bytes(),old)

    def test_repeating_moved_cancelled_cross_day(self):
        overnight = dict(MEETING,start="2026-12-24T15:30:00Z", end="2026-12-25T00:30:00+08:00")
        self.run_sync([MEETING,overnight])
        a,b = sync.read_json(self.path)["events"]
        self.assertNotEqual(a["id"],b["id"])
        other = self.data/"2026-12-25.json"
        self.assertEqual(sync.read_json(other)["events"],[b])
        moved = dict(MEETING,start="2026-12-25T13:00:00",end="2026-12-26T00:00:00")
        self.run_sync([moved,dict(overnight,isCancelled=True),dict(MEETING,myResponseType="Decline")])
        self.assertEqual(sync.read_json(self.path)["events"],[])
        self.assertEqual(len(sync.read_json(other)["events"]),1)
        self.assertEqual(sync.read_json(self.data/"2026-12-26.json")["events"],[])
        self.run_sync([])
        self.assertEqual(sync.read_json(other)["events"],[])

    def test_install_preserves_custom_edits_and_rollback(self):
        snapshots = self.folder.parent / "backups"
        pages = list(views.PAGES)
        before = {}
        for name in pages:
            path = self.folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            before[name] = ("自定义内容\r\n## 01 " + views.PAGES[name][0] + "\r\n正文").encode("utf-8-sig")
            path.write_bytes(before[name])
        views.deploy(self.folder, snapshots)
        views.deploy(self.folder, snapshots)
        self.assertEqual(len(list(snapshots.glob("*/installed.json"))),1)
        for name in pages:
            data = (self.folder/name).read_bytes()
            self.assertEqual(data.count(b"dv.view"),1)
            self.assertIn("自定义内容".encode(), data)
            self.assertTrue(data.endswith("正文".encode()))
            self.assertNotIn(b"\n",data.replace(b"\r\n",b""))
        js = self.folder/views.VIEW
        self.assertTrue(js.exists())
        saved = js.read_bytes()
        js.write_bytes(b"changed")
        with self.assertRaises(sync.SyncError):
            views.deploy(self.folder,snapshots,True)
        js.write_bytes(saved)
        views.deploy(self.folder,snapshots,True)
        self.assertFalse(js.exists())
        for name in pages:
            self.assertEqual(before[name],(self.folder/name).read_bytes())

    def test_lock_and_limit_split(self):
        with sync.lock(self.data):
            with self.assertRaises(sync.SyncError), sync.lock(self.data):
                pass
        self.cfg["maxResults"] = 2
        with patch.object(sync,"cli",side_effect=[[MEETING]*2, [MEETING], []]):
            self.assertEqual(list(sync.query(self.cfg,NOW.date(),NOW.date()+2*sync.DAY)),[MEETING])


if __name__ == "__main__":
    unittest.main(verbosity=2)

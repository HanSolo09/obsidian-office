"""Install just the two calendar blocks and their shared view. No diary edits."""
import hashlib
import json
import os
from pathlib import Path
import sys
from datetime import datetime

from sync import DEFAULT, HOME, load_config, SyncError, lock, read_json

PAGES = {
    "00-工作台/工作看板.md": ("管理关注", "week"),
    "90-系统/模板/日记模板.md": ("待办任务", "day"),
}
VIEW = "90-系统/组件/calendar.js"


def digest(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def insert(raw, source, marker, mode):
    text = raw.decode("utf-8-sig")
    prefix = raw[:3] if raw.startswith(b"\xef\xbb\xbf") else b""
    if "90-系统/组件/calendar" in text:
        if f'mode: "{mode}"' not in text:
            raise SyncError("review-existing-calendar")
        return raw
    lines = text.splitlines(keepends=True)
    anchors = [i for i, line in enumerate(lines) if line.startswith("## ") and marker in line]
    block = source.split("## 00", 1)[1].split("## 01", 1)[0]
    if len(anchors) != 1 or any(line.startswith("## 00") for line in lines):
        raise SyncError("review-section-headings")
    newline = "\r\n" if "\r\n" in text else "\n"
    lines.insert(anchors[0], ("## 00" + block).replace("\n", newline))
    return prefix + "".join(lines).encode("utf-8")


def replace(path, data):
    if data is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    tmp = path.with_suffix(path.suffix + ".calendar-tmp")
    with tmp.open("xb") as stream:
        stream.write(data)
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def deploy(vault, history, rollback=False):
    # Prepare all changes before touching any live file. Only fixed targets are writable.
    vault = vault.resolve()
    current, target = {}, {}
    for name in [*PAGES, VIEW]:
        path = vault / name
        if vault not in path.resolve().parents:
            raise SyncError("external-path")
        current[name] = path.read_bytes() if path.exists() else None
    if rollback:
        snapshots = sorted(history.glob("*/installed.json"))
        if not snapshots:
            raise SyncError("no-backup")
        record = snapshots[-1]
        for name, hashes in read_json(record).items():
            if name not in current or digest(current[name]) != hashes["after"]:
                raise SyncError("edited-after-install")
            target[name] = (record.parent / name).read_bytes() if hashes["before"] else None
            if digest(target[name]) != hashes["before"]:
                raise SyncError("invalid-backup")
    else:
        for name, (marker, mode) in PAGES.items():
            if current[name] is None:
                raise SyncError("missing-office-pages")
            target[name] = insert(current[name], (HOME.parent / name).read_text(encoding="utf8"), marker, mode)
        target[VIEW] = (HOME.parent / VIEW).read_bytes()
        target = {n:v for n,v in target.items() if v != current[n]}
        if not target:
            return
        folder = history / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        folder.mkdir(parents=True)
        for name in target:
            if current[name] is not None:
                replace(folder / name, current[name])
        record = folder / "installed.json"
        manifest = {n: {"before": digest(current[n]), "after": digest(v)} for n,v in target.items()}
        replace(folder / "pending.json", json.dumps(manifest).encode())

    done = []
    try:
        for name, data in target.items():
            path = vault / name
            if (path.read_bytes() if path.exists() else None) != current[name]:
                raise SyncError("concurrent-edit")
            replace(path, data)
            done.append(name)
        if rollback:
            record.rename(record.with_name("restored.json"))
        else:
            (folder / "pending.json").rename(record)
    except Exception:
        for name in reversed(done):
            replace(vault / name, current[name])
        raise


if __name__ == "__main__":
    if sys.argv[1:] not in (["install"], ["rollback"]):
        sys.exit("usage: views.py install|rollback")
    try:
        vault = Path(load_config(DEFAULT)["vault"]).resolve()
        key = hashlib.sha256(str(vault).encode("utf8")).hexdigest()[:16]
        base = Path(os.environ["LOCALAPPDATA"]) / "ObsidianOffice" / "calendar-backups" / key
        base.mkdir(parents=True, exist_ok=True)
        with lock(base):
            deploy(vault, base, sys.argv[1] == "rollback")
    except SyncError as exc:
        sys.exit(str(exc))

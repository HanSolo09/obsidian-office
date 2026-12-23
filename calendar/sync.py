"""Read-only local calendar bridge. Python 3.9+, no third-party dependencies."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

BEIJING = timezone(timedelta(hours=8))
DAY = timedelta(days=1)
HOME = Path(__file__).resolve().parent
DEFAULT = HOME / "config.local.json"


class SyncError(Exception):
    """Only constant error codes may reach logs."""


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic(path, value):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8",
                                     delete=False, suffix=".tmp") as out:
        temp = Path(out.name)
        try:
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.write("\n")
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def lock(folder):
    # OS releases the lock even if the task is terminated.
    with (folder / ".sync.lock").open("a+b") as handle:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise SyncError("already-running") from None
        yield


def load_config(path):
    config = read_json(path)
    if not isinstance(config, dict):
        raise SyncError("bad-config")
    for key, low, high in [("intervalMinutes", 1, 1440), ("pastWeeks", 0, 8),
                            ("futureWeeks", 0, 8), ("maxResults", 1, 500),
                            ("timeoutSeconds", 1, 120), ("detailLimit", 0, 100)]:
        if type(config.get(key)) is not int or not low <= config[key] <= high:
            raise SyncError("bad-config")
    for key, fields in [("listArgs", ("{start}", "{end}", "{max}")), ("getArgs", ("{id}",))]:
        args = config.get(key)
        if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args) or not all(
                field in args for field in fields):
            raise SyncError("bad-args")
    vault = Path(config["vault"])
    if not vault.is_absolute() or not (vault / ".obsidian").is_dir():
        raise SyncError("bad-vault")
    if (vault / ".git").exists() or HOME.parent in vault.resolve().parents or vault.resolve() in HOME.parents:
        raise SyncError("vault-in-repo")
    if vault.resolve() not in (vault / "80-数据" / "日程").resolve().parents:
        raise SyncError("external-data-path")
    if not Path(config["cli"]).is_absolute():
        raise SyncError("bad-cli-path")
    return config


def cli(cfg, action, **params):
    args = [cfg["cli"]] + [part.format(**params) for part in cfg[action + "Args"]]
    # npm on Windows can expose a .cmd shim. Keep all arguments shell-neutral.
    if Path(args[0]).suffix.lower() in (".bat", ".cmd") and (
            re.search(r'[%!"\r\n]', args[0]) or any(not re.fullmatch(
                r"[A-Za-z0-9_+=:/@.,-]+", part) for part in args[1:])):
        raise SyncError("unsafe-shim-argument")
    try:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=cfg["timeoutSeconds"],
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True)
    except subprocess.TimeoutExpired:
        raise SyncError("timeout") from None
    except (OSError, subprocess.CalledProcessError):
        raise SyncError("cli-failed") from None
    try:
        return json.loads(proc.stdout.decode("utf-8-sig"))
    except (ValueError, UnicodeError):
        raise SyncError("invalid-json") from None


def stamp(text):
    if not isinstance(text, str):
        raise SyncError("invalid-time")
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise SyncError("invalid-time") from None
    return (dt if dt.tzinfo else dt.replace(tzinfo=BEIJING)).astimezone(BEIJING)


def url(value):
    if isinstance(value, str) and not re.search(r'[\s\\\x00-\x1f]', value):
        try:
            u = urlsplit(value)
            if u.scheme == "https" and u.hostname and u.username is None:
                return value
        except ValueError:
            pass
    return ""


def event(item):
    if not isinstance(item, dict) or not isinstance(item.get("itemId"), str) or not item["itemId"].strip():
        raise SyncError("invalid-event")
    if type(item.get("isCancelled")) is not bool:
        raise SyncError("invalid-cancellation")
    response = str(item.get("myResponseType") or item.get("responseStatus") or "").lower()
    if item["isCancelled"] or response in ("decline", "declined") or item.get("isDeclined") is True:
        return None
    start, end = stamp(item.get("start")), stamp(item.get("end"))
    if end <= start or not isinstance(item.get("subject"), str):
        raise SyncError("invalid-event")
    return {
        "id": item["itemId"] + "@" + start.isoformat(),
        "title": item["subject"].strip() or "未命名会议",
        "start": start.isoformat(), "end": end.isoformat(),
        "location": item.get("location") if isinstance(item.get("location"), str) else "",
        "allDay": item.get("isAllDay") is True,
        "status": "tentative" if item.get("legacyFreeBusyStatus") == "Tentative" else "scheduled",
        "url": url(item.get("webLink") or item.get("webUrl")),
        "meetingUrl": url(item.get("onlineMeetingUrl")),
        "revision": item.get("changeKey") if isinstance(item.get("changeKey"), str) else ""
    }


def query(cfg, start, end):
    # Day slicing also tolerates CLIs with inclusive end dates. Refuse a capped batch.
    result = cli(cfg, "list", start=start.isoformat(), end=end.isoformat(), max=cfg["maxResults"])
    if not isinstance(result, list):
        raise SyncError("expected-list")
    if len(result) >= cfg["maxResults"]:
        if end - start <= DAY:
            raise SyncError("result-limit")
        mid = start + DAY * ((end - start).days // 2)
        yield from query(cfg, start, mid)
        yield from query(cfg, mid, end)
    else:
        yield from result


def previous(path):
    try:
        obj = read_json(path)
        return obj if isinstance(obj, dict) else {}
    except (ValueError, OSError):
        return {}


def collect(cfg, folder, now):
    monday = now.date() - DAY * now.weekday()
    first = monday - 7 * DAY * cfg["pastWeeks"]
    until = monday + 7 * DAY * (1 + cfg["futureWeeks"])
    days = {first + DAY*i: [] for i in range((until-first).days)}
    cache, meetings = {}, {}
    for d in days:
        for row in previous(folder / f"{d}.json").get("events") or []:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                cache[row["id"]] = row
    # Include the preceding day for sources which only filter by start time.
    cursor = first - DAY
    while cursor < until:
        stop = min(until, first if cursor < first else cursor + DAY*7)
        for item in query(cfg, cursor, stop):
            row = event(item)
            if row and stamp(row["start"]).date() < until and stamp(row["end"]) > datetime.combine(
                    first, time.min, BEIJING):
                meetings[row["id"]] = (row, item["itemId"])
        cursor = stop

    attempts = errors = 0
    for row, item_id in sorted(meetings.values(), key=lambda pair: pair[0]["start"]):
        start, end = stamp(row["start"]), stamp(row["end"])
        old = cache.get(row["id"], {})
        if not row["meetingUrl"] and row["revision"] and old.get("revision") == row["revision"]:
            row["meetingUrl"] = url(old.get("meetingUrl"))
            if old.get("checked"):
                row["checked"] = True
        if not row["meetingUrl"] and not row.get("checked") and end > now and attempts < cfg["detailLimit"]:
            attempts += 1
            try:
                detail = cli(cfg, "get", id=item_id)
                if not isinstance(detail, dict) or detail.get("itemId") != item_id or "onlineMeetingUrl" not in detail:
                    raise SyncError("invalid-detail")
                row["meetingUrl"] = url(detail.get("onlineMeetingUrl"))
                row["checked"] = True
            except SyncError:
                errors += 1
        for d, rows in days.items():
            if start.date() <= d and datetime.combine(d, time.min, BEIJING) < end:
                rows.append(row)
    return days, errors


def sync(cfg, folder, now):
    status_file = folder / "sync-status.json"
    status = {"ok": False, "attempt": now.isoformat(), "intervalMinutes": cfg["intervalMinutes"],
              "lastSuccess": previous(status_file).get("lastSuccess")}
    try:
        days, errors = collect(cfg, folder, now)
        # No writes to day files until all list queries and schema checks have passed.
        for d, rows in days.items():
            path = folder / f"{d}.json"
            doc = {"date": d.isoformat(), "events": rows}
            if previous(path) != doc:
                atomic(path, doc)
        status.update(ok=True, lastSuccess=now.isoformat(), detailErrors=errors,
                      first=str(min(days)), last=str(max(days)))
    except Exception as exc:
        status["error"] = str(exc) if isinstance(exc, SyncError) else "local-error"
    atomic(status_file, status)
    return status


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, default=DEFAULT)
    parser.add_argument("--init", action="store_true")
    parser.add_argument("--cli")
    parser.add_argument("--vault", type=Path)
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    try:
        if args.init:
            if args.config.exists():
                raise SyncError("config-exists")
            binary = shutil.which(args.cli or "") if args.cli else None
            if not binary or not args.vault:
                raise SyncError("need-cli-and-vault")
            cfg = read_json(HOME / "config.example.json")
            cfg.update(cli=str(Path(binary).absolute()), vault=str(args.vault.resolve()))
            if not (args.vault / ".obsidian").is_dir():
                raise SyncError("bad-vault")
            atomic(args.config, cfg)
        cfg = load_config(args.config)
        folder = Path(cfg["vault"]) / "80-数据" / "日程"
        if args.status:
            report = previous(folder / "sync-status.json")
        else:
            folder.mkdir(parents=True, exist_ok=True)
            with lock(folder):
                report = sync(cfg, folder, datetime.now(BEIJING))
        if sys.stdout:
            print(json.dumps(report, ensure_ascii=True))
        return 0 if report.get("ok") else 1
    except Exception as exc:
        if sys.stderr:
            print(str(exc) if isinstance(exc, SyncError) else "check-config-or-storage", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

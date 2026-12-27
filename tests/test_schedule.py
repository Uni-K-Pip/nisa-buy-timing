from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import re
from types import SimpleNamespace

import pytest

from nbt import schedule
from nbt.calendar import latest_us_session

JST = schedule.JST
WORKFLOW = (Path(__file__).resolve().parents[1] / ".github/workflows/pages.yml").read_text(encoding="utf-8")


@pytest.mark.parametrize(("moment", "slot"), [
    ("2026-12-21T06:59", None),  # 月曜の早朝は、日曜の夜の続き
    ("2026-12-21T07:00", ("morning", date(2026, 12, 21))),
    ("2026-12-21T21:29", ("morning", date(2026, 12, 21))),  # 朝の番が済んでいなければ、遅れても更新する
    ("2026-12-21T21:30", ("evening", date(2026, 12, 21))),
    ("2026-12-22T00:10", ("evening", date(2026, 12, 21))),
    ("2026-12-22T06:59", ("evening", date(2026, 12, 21))),
    ("2026-12-26T03:00", ("evening", date(2026, 12, 25))),  # 金曜の夜の続き
    ("2026-12-26T07:00", None),
    ("2026-12-27T23:00", None),
])
def test_slot_follows_the_actual_clock(moment, slot):
    assert schedule.current_slot(datetime.fromisoformat(moment).replace(tzinfo=JST)) == slot


def test_morning_starts_after_the_us_close_all_year():
    for offset in range(366):
        start = datetime(2026, 1, 1, 7, tzinfo=JST) + timedelta(days=offset)
        # 1 時間前でも、直前の米国営業日の通常取引は終わっている。
        assert latest_us_session(start - timedelta(hours=1)) == latest_us_session(start)


def test_each_slot_is_published_once():
    now = datetime(2026, 12, 21, 7, 20, tzinfo=JST)
    done = set()
    assert schedule.decide("schedule", now, done.__contains__) == ("morning", "published-morning-2026-12-21")
    done.add("published-morning-2026-12-21")
    assert schedule.decide("schedule", now + timedelta(hours=1), done.__contains__) == ("", "")
    assert schedule.decide("schedule", now.replace(hour=22), done.__contains__)[0] == "evening"
    # push と手動は、済んだ印に関係なく動き、定時の番を使わない。
    assert schedule.decide("push", now, lambda name: True) == ("push", "")
    assert schedule.decide("workflow_dispatch", now, lambda name: True) == ("manual", "")


@pytest.mark.parametrize(("output", "expected"), [
    ('{"artifacts": [{"name": "wanted", "expired": false}]}', True),
    ('{"artifacts": [{"name": "wanted", "expired": true}]}', False),
    ('{"artifacts": []}', False),
    ("not json", False),
])
def test_published_reads_the_marker(monkeypatch, output, expected):
    monkeypatch.setattr(schedule.subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout=output))
    assert schedule.published("wanted", "owner/repo") is expected


def test_published_continues_when_the_lookup_fails(monkeypatch):
    def fail(*args, **kwargs):
        raise OSError

    monkeypatch.setattr(schedule.subprocess, "run", fail)
    assert schedule.published("wanted", "owner/repo") is False


def test_main_writes_the_outputs(tmp_path, monkeypatch, capsys):
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.setattr(schedule, "published", lambda name, repository: False)
    schedule.main(["--event", "schedule", "--repository", "owner/repo"], now=datetime(2026, 12, 21, 7, 20, tzinfo=JST))
    expected = "kind=morning\nmarker=published-morning-2026-12-21\n"
    assert output.read_text(encoding="utf-8") == capsys.readouterr().out == expected


def scheduled_hours():
    # 1 行に 1 つの時刻だけを書く(まとめると、遅れたときに間引かれる)。
    crons = re.findall(r'^    - cron: "(\d+) (\d+) \* \* \*"$', WORKFLOW, re.MULTILINE)
    assert crons and len(crons) == WORKFLOW.count("- cron:")
    return [(int(hour), int(minute)) for minute, hour in crons]


@pytest.mark.parametrize("delay", [0, 3, 5, 9, 12, 18])
def test_morning_is_published_early_even_when_every_run_is_late(delay):
    """すべての予定が同じだけ遅れても、平日の朝 9 時までに 1 回だけ更新する。"""
    start = datetime(2026, 12, 13, tzinfo=timezone.utc)
    runs = sorted(start + timedelta(days=day, hours=hour + delay, minutes=minute)
                  for day in range(14) for hour, minute in scheduled_hours())
    done, mornings = set(), {}
    for run in runs:
        kind, name = schedule.decide("schedule", run, done.__contains__)
        if name:
            done.add(name)
        if kind == "morning":
            assert name not in mornings
            mornings[name] = run.astimezone(JST)
    for day in (date(2026, 12, 15) + timedelta(days=offset) for offset in range(10)):
        name = f"published-morning-{day.isoformat()}"
        if day.weekday() < 5:
            assert mornings[name].date() == day and mornings[name].hour < 9
        else:
            assert name not in mornings

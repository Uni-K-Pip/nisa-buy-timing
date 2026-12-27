from base64 import urlsafe_b64decode
from datetime import date
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace

import pytest

from nbt import notify
from nbt.notify import crossed, main, notifications, signing_key
from scripts import privacy_check
from scripts.setup_push import encoded


@pytest.fixture(autouse=True)
def clock(monkeypatch, capsys):
    """実際には待たない。sleep は偽の時計を進め、待つ前に出ていた出力を残す。"""
    state = SimpleNamespace(now=1000.0, slept=[], printed_before_wait=[])

    def sleep(seconds):
        state.printed_before_wait.append("".join(capsys.readouterr()))
        state.slept.append(seconds)
        state.now += seconds

    monkeypatch.setattr(notify, "time", SimpleNamespace(monotonic=lambda: state.now, sleep=sleep))
    return state


@pytest.fixture
def sample():
    fund = {
        "id": "demo", "short_name": "試験用",
        "score": {"previous_value": 69, "value": 70, "category_name": "割安寄り"},
        "proxy": {"index": {"previous_value": 112, "value": 88}},
        "nav": {"previous_value": 101, "value": 99},
        "ml": {"valid": True, "previous_probability": 0.45, "probability": 0.4},
        "settlement": {"last_order_date": "2026-12-23"},
    }
    latest = {"funds": [fund], "run_kind": "morning"}
    rules = {
        "funds": ["demo"], "score_at_least": 70,
        "levels": [{"fund_id": "demo", "kind": "nav", "op": "<=", "value": 100}],
        "drops": [{"fund_id": "demo", "kind": "index", "reference_value": 100, "pct": 10}],
        "dates": [{"fund_id": "demo", "date": "2026-12-23", "label": "非公開テスト用ラベル", "days_before": [0, 1]}],
        "year_end": {"fund_ids": ["demo"], "days_before": [5, 1]},
        "ml": {"enabled": True, "prob_at_most": 0.4, "valid_only": True},
    }
    config = {"v": 1, "subscriptions": [{"endpoint": "https://push.example.com/test-endpoint"}], "rules": rules}
    return latest, config


def test_crossing_and_date_rules(sample):
    latest, config = sample
    count, messages = notifications(config["rules"], latest, date(2026, 12, 22))
    assert count == 6
    assert len(messages) == 6
    assert any("注文済みなら不要です" in message["body"] for message in messages)
    assert any("残り 1 国内営業日" in message["body"] for message in messages)
    assert all(message["url"] == "./" for message in messages)
    assert [message for message in notifications(config["rules"], latest, date(2026, 12, 23))[1]
            if message["title"].startswith("予定日")]
    assert not [message for message in notifications(config["rules"], latest, date(2026, 12, 24))[1]
                if message["title"].startswith("予定日")]
    assert not crossed(70, 80, 70, above=True)
    assert not crossed(90, 89, 90)
    assert not crossed(None, 70, 70, above=True)
    latest["funds"][0]["ml"]["valid"] = False
    assert len(notifications(config["rules"], latest, date(2026, 12, 22))[1]) == 5


@pytest.mark.parametrize(("previous", "current", "limit", "body"), [
    (82.299, 82.3, 82.3, "スコア 82.3"),
    (82.299, 82.319, 82.31, "スコア 82.31"),
    (82.299, 82.309, 82.31, None),
    (82.299, 82.319, 82.315, "スコア 82.319"),
    (79.99, 79.99999999999999, 79.995, "スコア 79.99999999999999"),
])
def test_score_crosses_at_full_precision_and_truncates_body(sample, previous, current, limit, body):
    latest, _ = sample
    latest["funds"][0]["score"].update(previous_value=previous, value=current)
    _, messages = notifications({"funds": ["demo"], "score_at_least": limit}, latest, date(2026, 12, 22))
    if body is None:
        assert not messages
    else:
        assert messages[0]["body"].split("（")[0] == body


@pytest.mark.parametrize(("previous", "current", "limit", "body"), [
    (0.400001, 0.4, 0.4, "40.0%"),
    (0.41, 0.400001, 0.4, None),
    (0.41, 0.40051, 0.40051, "40.0%"),
])
def test_ml_crosses_at_full_precision_and_formats_body(sample, previous, current, limit, body):
    latest, _ = sample
    latest["funds"][0]["ml"].update(previous_probability=previous, probability=current)
    rules = {"funds": ["demo"], "ml": {"enabled": True, "prob_at_most": limit}}
    _, messages = notifications(rules, latest, date(2026, 12, 22))
    if body is None:
        assert not messages
    else:
        assert len(messages) == 1
        assert body in messages[0]["body"]


@pytest.mark.parametrize(("runs", "expected"), [
    ([("2026-11-26", "2026-11-25"), ("2026-11-27", "2026-11-25")], [2, 0]),
    ([("2026-11-25", "2026-11-24"), ("2026-11-26", "2026-11-25")], [2, 2]),
    ([("2026-11-30", "2026-11-27"), ("2026-12-01", "2026-11-27")], [2, 0]),
    ([("2026-11-24", "2026-11-20"), ("2026-11-25", "2026-11-20")], [0, 0]),
])
def test_index_crossing_only_for_new_us_session(sample, runs, expected):
    latest, config = sample
    fund = latest["funds"][0]
    rules = {"levels": [{"fund_id": "demo", "kind": "index", "op": "<=", "value": 90}],
             "drops": config["rules"]["drops"]}
    for (run_day, quote_day), count in zip(runs, expected):
        fund["proxy"]["index"]["date"] = quote_day
        assert len(notifications(rules, latest, date.fromisoformat(run_day))[1]) == count


def test_nav_crossing_across_japanese_holiday(sample):
    latest, config = sample
    latest["funds"][0]["nav"]["date"] = "2026-11-20"
    rules = {"levels": config["rules"]["levels"],
             "drops": [{"fund_id": "demo", "kind": "nav", "reference_value": 200, "pct": 50}]}
    assert len(notifications(rules, latest, date(2026, 11, 23))[1]) == 2
    assert not notifications(rules, latest, date(2026, 11, 24))[1]
    latest["funds"][0]["nav"]["date"] = "2026-11-24"
    assert len(notifications(rules, latest, date(2026, 11, 25))[1]) == 2


def test_nav_published_before_a_late_morning_run_is_sent_once(sample):
    latest, config = sample
    latest["funds"][0]["nav"]["date"] = "2026-11-25"
    rules = {"levels": config["rules"]["levels"]}
    assert not notifications(rules, latest, date(2026, 11, 25))[1]
    assert len(notifications(rules, latest, date(2026, 11, 26))[1]) == 1
    assert not notifications(rules, latest, date(2026, 11, 27))[1]


def test_signals_for_next_business_day_wait_through_japanese_holiday(sample):
    latest, config = sample
    for key in ("score", "ml"):
        latest["funds"][0][key]["date"] = "2026-11-24"
    rules = {key: config["rules"][key] for key in ("funds", "score_at_least", "ml")}
    assert not notifications(rules, latest, date(2026, 11, 23))[1]
    _, messages = notifications(rules, latest, date(2026, 11, 24))
    assert [message["title"].split(":")[0] for message in messages] == [
        "買い時シグナル", "実験モデルの参考情報",
    ]


@pytest.mark.parametrize(("signal_day", "expected"), [
    ("2026-11-25", 0), ("2026-11-26", 2), ("2026-11-27", 0), (None, 2), ("invalid", 2), (123, 2),
])
def test_signals_require_todays_date_when_available(sample, signal_day, expected):
    latest, config = sample
    for key in ("score", "ml"):
        latest["funds"][0][key]["date"] = signal_day
    rules = {key: config["rules"][key] for key in ("funds", "score_at_least", "ml")}
    assert len(notifications(rules, latest, date(2026, 11, 26))[1]) == expected


@pytest.mark.parametrize("quote_day", [None, "invalid", 123])
def test_quotes_with_unavailable_date_keep_crossing_rules(sample, quote_day):
    latest, config = sample
    fund = latest["funds"][0]
    fund["nav"]["date"] = fund["proxy"]["index"]["date"] = quote_day
    rules = {key: config["rules"][key] for key in ("levels", "drops")}
    assert len(notifications(rules, latest, date(2026, 11, 27))[1]) == 2


@pytest.mark.parametrize(("planned", "run_day", "expected"), [
    ("2026-11-30", "2026-11-27", 1), ("2026-11-30", "2026-11-29", 0),
    ("2026-11-30", "2026-11-30", 1),
    ("2026-11-28", "2026-11-27", 1), ("2026-11-28", "2026-11-28", 0),
    ("2026-12-01", "2026-11-30", 1), ("2026-12-01", "2026-12-01", 1),
])
def test_date_reminders_move_weekends_and_send_once(sample, planned, run_day, expected):
    latest, _ = sample
    reminder = {"fund_id": "demo", "date": planned, "label": "1回目", "days_before": [0, 1]}
    rules = {"dates": [reminder, reminder.copy()]}
    _, messages = notifications(rules, latest, date.fromisoformat(run_day))
    assert len(messages) == expected
    assert all(planned in message["body"] for message in messages)


def test_notify_logs_only_the_outcome(sample, tmp_path, monkeypatch, capsys, clock):
    latest, config = sample
    (tmp_path / "latest.json").write_text(json.dumps(latest), encoding="utf-8")
    monkeypatch.setenv("PUSH_CONFIG", json.dumps(config))
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "synthetic-test-secret")
    sent = []
    failures = {1: "gone", 2: "os", 3: "os"}
    pace = {"seconds": 1.5}

    class Gone(Exception):
        response = type("Response", (), {"status_code": 410})()

    def sender(**request):
        sent.append(request)
        clock.now += pace["seconds"]
        assert request["ttl"] == 43_200
        assert request["vapid_claims"]["sub"].startswith("https://")
        print(request["subscription_info"], request["data"])
        failure = failures.get(len(sent))
        if failure == "gone":
            raise Gone(str(request))
        if failure:
            raise OSError(str(request))

    def run(**options):
        started = clock.now
        code = main(["--send", "--data", str(tmp_path)], sender=sender, **options)
        return code, clock.now - started

    assert run(today=date(2026, 12, 22)) == (1, 20)
    assert len(sent) == 6
    result = capsys.readouterr()
    assert result.out == "notify: error\n"
    # 失敗 3 件(期限切れ 1、OSError 2)でも、種類ごとに 1 行だけ。件数は出ない。
    assert result.err.splitlines() == ["OSError", "expired"]
    for value in ("test-endpoint", "非公開テスト用ラベル", "synthetic-test-secret"):
        assert value not in result.out + result.err

    # 通知を送った日と、条件を 1 つも満たさなかった日は、ログも所要時間も同じになる。
    assert run(today=date(2026, 12, 22)) == (0, 20)
    assert len(sent) == 12
    sending_day = capsys.readouterr()
    assert (sending_day.out, sending_day.err) == ("notify: ok\n", "")
    quiet = {**config, "rules": {"funds": ["demo"], "score_at_least": 95}}
    monkeypatch.setenv("PUSH_CONFIG", json.dumps(quiet))
    assert run(today=date(2026, 12, 22)) == (0, 20)
    assert len(sent) == 12
    assert capsys.readouterr() == sending_day
    assert clock.slept == [11, 11, 20]

    # 送信が 20 秒を超えた日は、待たずに終える。
    monkeypatch.setenv("PUSH_CONFIG", json.dumps(config))
    pace["seconds"] = 5
    assert run(today=date(2026, 12, 22)) == (0, 30)
    assert capsys.readouterr() == sending_day

    monkeypatch.setenv("PUSH_CONFIG", "{")
    assert run() == (1, 20)
    result = capsys.readouterr()
    assert (result.out, result.err) == ("notify: error\n", "JSONDecodeError\n")
    # ログの行は、待ったあとにまとめて出る(途中で出すと、その行の時刻が残る)。
    assert clock.printed_before_wait == [""] * 5

    # 送らない実行(朝でない、Secret がない)は待たない。
    monkeypatch.setenv("PUSH_CONFIG", json.dumps(config))
    latest["run_kind"] = "evening"
    (tmp_path / "latest.json").write_text(json.dumps(latest), encoding="utf-8")
    assert run() == (0, 0)
    monkeypatch.delenv("PUSH_CONFIG")
    assert run() == (0, 0)
    assert len(sent) == 18
    result = capsys.readouterr()
    assert (result.out, result.err) == ("notify: skipped\n" * 2, "")


def test_dry_run_writes_only_to_file_and_refuses_actions(sample, tmp_path, monkeypatch, capsys, clock):
    latest, config = sample
    (tmp_path / "latest.json").write_text(json.dumps(latest), encoding="utf-8")
    monkeypatch.setenv("PUSH_CONFIG", json.dumps(config))
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    output = tmp_path / "push-config-test.json"
    args = ["--dry-run", str(output), "--data", str(tmp_path)]
    assert main(args, today=date(2026, 12, 22)) == 0
    assert len(json.loads(output.read_text(encoding="utf-8"))) == 6
    result = capsys.readouterr()
    assert (result.out, result.err) == ("notify: ok\n", "")
    output.unlink()
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert main(args) == 1
    assert not output.exists()
    result = capsys.readouterr()
    assert (result.out, result.err) == ("notify: error\n", "PermissionError\n")
    assert clock.slept == []


def test_vapid_signs_with_a_project_site_url():
    from py_vapid import Vapid

    generated = Vapid()
    generated.generate_keys()
    private = generated.private_key.private_numbers().private_value.to_bytes(32, "big")
    subject = "https://site.example.com/example-project/"
    signer = signing_key(encoded(private).decode("ascii"), subject)
    headers = signer.sign({"sub": subject, "aud": "https://push.example.com"})
    token = headers["Authorization"].split("t=", 1)[1].split(",", 1)[0]
    claims = token.split(".")[1]
    assert json.loads(urlsafe_b64decode(claims + "=" * (-len(claims) % 4)))["sub"] == subject


def test_privacy_scanner_checks_tracked_and_untracked(tmp_path, monkeypatch, capsys):
    subprocess.run(["git", "init", "--quiet"], cwd=tmp_path, check=True, capture_output=True)
    monkeypatch.setattr(privacy_check, "ROOT", tmp_path)
    (tmp_path / ".gitignore").write_text("ignored.json\n", encoding="utf-8")
    (tmp_path / "ignored.json").write_text(json.dumps({"budget": 42}), encoding="utf-8")
    (tmp_path / "tracked.txt").write_text("holder" + "@" + "invalid.test", encoding="utf-8")
    subprocess.run(["git", "add", "tracked.txt"], cwd=tmp_path, check=True, capture_output=True)
    (tmp_path / "untracked.json").write_text(json.dumps({"plans": []}), encoding="utf-16")
    assert privacy_check.main() == 1
    captured = capsys.readouterr()
    assert "issues=2" in captured.out
    assert "holder" not in captured.out + captured.err
    assert "tracked.txt" not in captured.err


@pytest.mark.parametrize(("file", "data", "violation"), [
    ("README.md", "Contact test" + "@" + "example.com", False),
    ("README.md", "user" + "@" + "users.noreply.github.com", False),
    ("README.md", "C:" + chr(92) + "Users" + chr(92) + "sample", True),
    ("local.json", json.dumps({"full_" + "name": "非公開"}), True),
    ("example.txt", "-" * 5 + "BEGIN PRIVATE KEY" + "-" * 5, True),
    ("example.txt", "VAPID_" + "PRIVATE_KEY=" + "synthetic", True),
    ("site/index.html", '<script src="' + 'https:' + '//assets.example.com/app.js"></script>', True),
    ("site/index.html", "<script>console.log(1)</script>", True),
    ("site/styles.css", '@' + 'import "https:' + '//assets.example.com/style.css";', True),
    ("site/js/test.js", 'fetch("' + 'https:' + '//data.example.com/api")', True),
])
def test_privacy_patterns(file, data, violation):
    assert bool(privacy_check.violations_for(Path(file), data)) is violation

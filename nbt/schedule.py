"""定時の実行が、いま更新する番かを決める(docs/SPEC.md 7 章)。

GitHub Actions の定時実行は数時間遅れることがある。どの予定の時刻から始まったかではなく、
実際に動いた時刻で朝と夜を決め、同じ番は 1 回だけ更新する。
依存パッケージを入れる前に動かすので、標準ライブラリだけを使う。
"""

import argparse
from datetime import datetime, time, timedelta, timezone
import json
import os
import subprocess
import time as time_module

JST = timezone(timedelta(hours=9), "JST")
# 米国の通常取引は、冬時間で 6:00、夏時間で 5:00(JST)に終わる。終値が出そろってから朝の番を始める。
MORNING = time(7)
# 当日の基準価額が公表されたあと。
EVENING = time(21, 30)


def current_slot(now):
    """いまの番を (朝か夜か, その番の日付) で返す。土日の昼と夜は番がない。"""
    local = now.astimezone(JST)
    day = local.date()
    if local.time() < MORNING:
        kind, day = "evening", day - timedelta(days=1)
    elif local.time() < EVENING:
        kind = "morning"
    else:
        kind = "evening"
    return (kind, day) if day.weekday() < 5 else None


def marker(slot):
    kind, day = slot
    return f"published-{kind}-{day.isoformat()}"


def _is_marker(item, name):
    # 外から来た変更の実行も同じ名前の成果物を作れるので、このリポジトリの main の実行だけを数える。
    run = item["workflow_run"]
    return (item["name"] == name and not item["expired"] and run["head_branch"] == "main"
            and run["head_repository_id"] == run["repository_id"])


def published(name, repository, *, attempts=3, wait=5):
    """その番の更新が済んでいれば True。

    調べられないときは例外にして、その回を失敗で終える。更新すると同じ通知を送り直しうるし、
    次の毎時の回がもう一度調べるので、更新は抜けない。
    """
    for attempt in range(attempts):
        try:
            result = subprocess.run(
                ["gh", "api", f"repos/{repository}/actions/artifacts?per_page=100&name={name}"],
                capture_output=True, text=True, timeout=60, check=True,
            )
            return any(_is_marker(item, name) for item in json.loads(result.stdout)["artifacts"])
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
            if attempt + 1 == attempts:
                raise RuntimeError("この番の更新が済んだかを確かめられませんでした") from error
            time_module.sleep(wait)


def decide(event, now, done):
    """(実行の種類, 済みの印の名前) を返す。何もしないときは種類を空にする。"""
    if event != "schedule":
        return ("push" if event == "push" else "manual"), ""
    slot = current_slot(now)
    if slot is None or done(marker(slot)):
        return "", ""
    return slot[0], marker(slot)


def main(argv=None, *, now=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--event", required=True)
    parser.add_argument("--repository", required=True)
    args = parser.parse_args(argv)
    kind, name = decide(args.event, now or datetime.now(JST), lambda name: published(name, args.repository))
    lines = f"kind={kind}\nmarker={name}\n"
    print(lines, end="")
    if path := os.getenv("GITHUB_OUTPUT"):
        with open(path, "a", encoding="utf-8") as output:
            output.write(lines)


if __name__ == "__main__":
    main()

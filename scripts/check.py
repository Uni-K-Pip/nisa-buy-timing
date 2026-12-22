"""合格基準の入口。人、agent、CI が同じコマンド(python scripts/check.py)を呼ぶ。

1 つが失敗しても残りを続け、最後に失敗した物をまとめる。
"""

from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
STEPS = [
    ("計算とビルドのテスト", [sys.executable, "-m", "pytest", "-q"]),
    ("画面のテスト", ["node", "--test", "tests/js/*.test.mjs"]),
    ("公開してよい内容か", [sys.executable, "scripts/privacy_check.py"]),
]


def main():
    failed = []
    for name, command in STEPS:
        print(f"\n▶ {name}", flush=True)
        try:
            code = subprocess.run(command, cwd=ROOT).returncode
        except FileNotFoundError as error:
            print(f"実行できません: {error}")
            code = 1
        if code:
            failed.append(name)
    print(f"\ncheck 失敗: {'、'.join(failed)}" if failed else "\ncheck 成功", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    sys.exit(main())

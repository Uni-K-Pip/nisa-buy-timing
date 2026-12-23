"""合格基準の入口。人、agent、CI が同じコマンド(python scripts/check.py)を呼ぶ。

1 つが失敗しても残りを続け、最後に失敗した物をまとめる。
終了時の検査は出力の末尾だけを伝えるので、失敗した物の出力の終わりを、最後にもう一度出す。
"""

from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
STEPS = [
    ("計算とビルドのテスト", [sys.executable, "-m", "pytest", "-q"]),
    ("画面のテスト", ["node", "--test", "--test-reporter=spec", "tests/js/*.test.mjs"]),
    ("公開してよい内容か", [sys.executable, "scripts/privacy_check.py"]),
]
REPEAT = 2400  # もう一度出す量の合計(バイト)


def run(command):
    """出力をそのまま流しながら控え、終了コードと一緒に返す。"""
    lines = []
    with subprocess.Popen(command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
        for line in process.stdout:
            sys.stdout.buffer.write(line)
            sys.stdout.buffer.flush()
            lines.append(line)
    return process.returncode, b"".join(lines)


def main():
    failed = []
    for name, command in STEPS:
        print(f"\n▶ {name}", flush=True)
        try:
            code, output = run(command)
        except OSError as error:
            print(f"実行できません: {error}")
            code, output = 1, str(error).encode()
        if code:
            failed.append((name, output))
    for name, output in failed:
        size = REPEAT // len(failed)
        # 途中から始まる行は落とす。
        tail = output if len(output) <= size else output[-size:].partition(b"\n")[2]
        print(f"\n✖ {name}(出力の終わり)", flush=True)
        sys.stdout.buffer.write(tail)
        sys.stdout.buffer.flush()
    print(f"\ncheck 失敗: {'、'.join(name for name, _ in failed)}" if failed else "\ncheck 成功", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    sys.exit(main())

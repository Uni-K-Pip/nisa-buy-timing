"""合格基準の入口。人、agent、CI が同じコマンド(python scripts/check.py)を呼ぶ。

1 つが失敗しても残りを続け、最後に失敗した物をまとめる。
終了時の検査は出力の末尾だけを伝えるので、落ちたテストの名前を、最後にまとめて出す。
"""

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
STEPS = [
    ("計算とビルドのテスト", [sys.executable, "-m", "pytest", "-q"]),
    ("画面のテスト", ["node", "--test", "--test-reporter=spec", "tests/js/*.test.mjs"]),
    ("公開してよい内容か", [sys.executable, "scripts/privacy_check.py"]),
]
REPEAT = 2400  # 最後にまとめて出す量の合計(バイト)
FAILURES = (b"FAILED ", b"ERROR ", "✖ ".encode())  # pytest と node が、落ちた物の行の頭に付ける印


def run(command):
    """出力をそのまま流しながら控え、終了コードと一緒に返す。"""
    chunks = []
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    with subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
        while chunk := process.stdout.read1():
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
            chunks.append(chunk)
    return process.returncode, b"".join(chunks)


def digest(output, size):
    """落ちた物の名前の一覧。名前が見つからなければ、出力の終わり。"""
    lines = dict.fromkeys(line.strip() for line in output.splitlines())
    names = b"\n".join(line for line in lines if line.startswith(FAILURES) and not line.endswith(b"failing tests:"))
    if names:
        return names if len(names) <= size else names[:size].rpartition(b"\n")[0] + "\nほかにもある".encode()
    return output if len(output) <= size else output[-size:].partition(b"\n")[2]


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
        print(f"\n✖ {name}", flush=True)
        sys.stdout.buffer.write(digest(output, REPEAT // len(failed)) + b"\n")
        sys.stdout.buffer.flush()
    print(f"\ncheck 失敗: {'、'.join(name for name, _ in failed)}" if failed else "\ncheck 成功", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    sys.exit(main())

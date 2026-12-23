"""合格基準の入口。人、agent、CI が同じコマンド(python scripts/check.py)を呼ぶ。

1 つが失敗しても残りを続け、最後に失敗した物をまとめる。
終了時の検査は出力の末尾だけを伝えるので、落ちたテストの名前を、最後にまとめて出す。
"""

import codecs
import io
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
STEPS = [
    ("計算とビルドのテスト", [sys.executable, "-m", "pytest", "-q"]),
    ("画面のテスト", ["node", "--test", "--test-reporter=spec", "tests/js/*.test.mjs"]),
    ("公開してよい内容か", [sys.executable, "scripts/privacy_check.py"]),
]
REPEAT = 2400  # 最後にまとめて出す量の合計(文字)
# pytest と node が、落ちた物の行の頭に付ける印。テスト中のログの行(ERROR の後の空白が 2 つ以上)は拾わない。
FAILURE = re.compile(r"(?:FAILED|ERROR) \S|✖ ")


def run(command):
    """出力をそのまま流しながら控え、終了コードと一緒に返す。"""
    # 日本語の途中で区切れたバイトを Windows の画面へ書くと止まるので、文字にそろえてから書く。
    decoder = io.IncrementalNewlineDecoder(codecs.getincrementaldecoder("utf-8")("replace"), translate=True)
    parts = []
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    with subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
        while True:
            chunk = process.stdout.read1()
            parts.append(decoder.decode(chunk, final=not chunk))
            sys.stdout.write(parts[-1])
            sys.stdout.flush()
            if not chunk:
                break
    return process.returncode, "".join(parts)


def digest(output, size):
    """落ちた物の名前の一覧。名前が見つからなければ、出力の終わり。"""
    output = re.sub(r"\x1b\[[0-9;]*m", "", output)  # 色の指定
    lines = dict.fromkeys(line.strip() for line in output.splitlines())
    # 長い説明文が、ほかのテストの名前を押し出さないようにする。
    names = "\n".join(line[:160] for line in lines if FAILURE.match(line) and not line.endswith("failing tests:"))
    if len(names or output) <= size:
        return names or output
    # 行の途中で切れた端は落とす。1 行だけで上限を超えるときは、その行の一部を残す。
    if names:
        return (names[:size].rpartition("\n")[0] or names[:size]) + "\nほかにもある"
    return output[-size:].partition("\n")[2] or output[-size:]


def main():
    failed = []
    for name, command in STEPS:
        print(f"\n▶ {name}", flush=True)
        try:
            code, output = run(command)
        except OSError as error:
            print(f"実行できません: {error}")
            code, output = 1, str(error)
        if code:
            failed.append((name, output))
    for name, output in failed:
        print(f"\n✖ {name}\n{digest(output, REPEAT // len(failed))}", flush=True)
    print(f"\ncheck 失敗: {'、'.join(name for name, _ in failed)}" if failed else "\ncheck 成功", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    sys.exit(main())

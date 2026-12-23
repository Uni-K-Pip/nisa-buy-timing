import sys

from scripts import check


def step(name, code):
    return name, [sys.executable, "-c", code]


def test_failed_output_stays_at_the_end(monkeypatch, capfdbinary):
    # 終了時の検査は、出力の末尾 3000〜4000 文字だけを伝える。落ちた理由は、後の検査の長い出力に埋もれない。
    noise = "print('x' * 70 + '\\n' * 1, end=''); " * 200
    monkeypatch.setattr(check, "STEPS", [
        step("前の検査", f"{noise} print('理由-1'); raise SystemExit(1)"),
        step("壊れた検査", "import sys; print('reason-2', file=sys.stderr); raise SystemExit(3)"),
        step("後の検査", noise),
    ])
    assert check.main() == 1
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    assert "理由-1" in out[-3000:] and "reason-2" in out[-3000:]
    assert out.count("理由-1") == 2  # 流れの中にも残す
    assert out.rstrip().endswith("check 失敗: 前の検査、壊れた検査")


def test_failed_names_come_before_stack_traces():
    names = [f"FAILED tests/test_a.py::test_{i} - assert" for i in range(6)] + ["✖ 画面の計算 (1.2ms)"]
    log = "\n".join(line for name in names for line in (name, *["    at stack"] * 40)) + "\n\x1b[31m✖ failing tests:\x1b[39m\n  \x1b[31m✖ 画面の計算 (1.2ms)\x1b[39m\n"
    assert check.digest(log, 800).splitlines() == names
    noisy = "\n".join([*(f"ERROR    root:a.py:{i} 記録" for i in range(99)), "FAILED a::long - " + "x" * 999, names[0]])
    assert [line[:14] for line in check.digest(noisy, 800).splitlines()] == ["FAILED a::long", names[0][:14]]
    assert check.digest(log, 100).splitlines() == [*names[:2], "ほかにもある"]
    assert check.digest(names[0], 20).splitlines() == [names[0][:20], "ほかにもある"]
    assert check.digest("x" * 30, 20) == "x" * 20


def test_characters_split_between_reads_are_kept(monkeypatch, capfdbinary):
    code = "import sys; sys.stdout.buffer.write(b'x' * 8191 + '日本語'.encode() * 50 + b'\\r\\n')"
    monkeypatch.setattr(check, "STEPS", [step("検査", code)])
    assert check.main() == 0
    out = capfdbinary.readouterr().out.decode("utf-8")
    assert "x" * 8191 + "日本語" * 50 in out and "\r\r" not in out


def test_passed_output_is_not_repeated(monkeypatch, capfdbinary):
    monkeypatch.setattr(check, "STEPS", [step("検査", "print('ok-line')")])
    assert check.main() == 0
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    assert out.count("ok-line") == 1 and out.rstrip().endswith("check 成功")

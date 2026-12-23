import sys

from scripts import check


def step(name, code):
    return name, [sys.executable, "-c", code]


def test_failed_output_stays_at_the_end(monkeypatch, capfdbinary):
    # 終了時の検査は、出力の末尾 3000〜4000 文字だけを伝える。落ちた理由は、後の検査の長い出力に埋もれない。
    noise = "print('x' * 70 + '\\n' * 1, end=''); " * 200
    monkeypatch.setattr(check, "STEPS", [
        step("前の検査", f"{noise} print('reason-1'); raise SystemExit(1)"),
        step("壊れた検査", "import sys; print('reason-2', file=sys.stderr); raise SystemExit(3)"),
        step("後の検査", noise),
    ])
    assert check.main() == 1
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    assert "reason-1" in out[-3000:] and "reason-2" in out[-3000:]
    assert out.count("reason-1") == 2  # 流れの中にも残す
    assert out.rstrip().endswith("check 失敗: 前の検査、壊れた検査")


def test_passed_output_is_not_repeated(monkeypatch, capfdbinary):
    monkeypatch.setattr(check, "STEPS", [step("検査", "print('ok-line')")])
    assert check.main() == 0
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    assert out.count("ok-line") == 1 and out.rstrip().endswith("check 成功")

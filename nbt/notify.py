import argparse
from contextlib import redirect_stderr, redirect_stdout
from datetime import date, datetime, timedelta, timezone
from datetime import time as wall_time
from decimal import Decimal, ROUND_DOWN
from io import StringIO
import json
import logging
import math
import os
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit

from .calendar import business_days_between, is_business_day, latest_us_session, previous_weekday
from .series import truncate_score

ROOT = Path(__file__).resolve().parents[1]
JST = timezone(timedelta(hours=9), "JST")
# --send の実行にかける最短の秒数。送信のある日だけ長くかかると、公開のログの時刻から
# 通知を送った日が分かるので、早く済んだ日は待ってそろえる。
SEND_SECONDS = 20


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def crossed(previous, current, threshold, *, above=False):
    if not all(number(value) for value in (previous, current, threshold)):
        return False
    return previous < threshold <= current if above else previous > threshold >= current


def price_quote(fund, kind):
    if kind == "index":
        return fund["proxy"].get("index") or {}
    if kind == "nav":
        return fund.get("nav") or {}
    return {}


def source_date(record):
    try:
        return date.fromisoformat(record.get("date"))
    except (TypeError, ValueError):
        return None


def probability_text(probability, limit):
    displayed = f"{probability:.1%}"
    if Decimal(displayed[:-1]) > Decimal(str(limit)) * 100:
        percent = Decimal(str(probability)) * 100
        displayed = f"{percent.quantize(Decimal('0.1'), rounding=ROUND_DOWN)}%"
    return displayed


def score_text(score, limit):
    displayed = truncate_score(score)
    return f"{displayed:g}" if displayed >= limit else str(score)


def notifications(rules, latest, today):
    funds = {fund["id"]: fund for fund in latest["funds"]}
    messages = []
    count = 0
    prior_weekday = previous_weekday(today)
    prior_us_session = latest_us_session(datetime.combine(prior_weekday, wall_time(7, 30), JST))

    def add(fund, heading, body):
        messages.append({"title": f"{heading}: {fund['short_name']}", "body": body, "url": "./"})

    for fund_id in dict.fromkeys(rules.get("funds", [])):
        fund = funds.get(fund_id)
        if fund is None:
            continue
        score = fund["score"]
        limit = rules.get("score_at_least")
        if number(limit):
            count += 1
            if source_date(score) in (None, today) and crossed(
                score.get("previous_value"), score.get("value"), limit, above=True
            ):
                reason = next((item for item in score.get("elements", []) if item["key"] == "dd252"), None)
                detail = f"{reason['description']}。" if reason else ""
                value = score_text(score["value"], limit)
                add(fund, "買い時シグナル",
                    f"スコア {value}（{score['category_name']}）。{detail}判断と注文はご自身で。")
        ml = rules.get("ml", {})
        if ml.get("enabled"):
            count += 1
            experiment = fund.get("ml", {})
            limit = ml.get("prob_at_most")
            if experiment.get("valid") and source_date(experiment) in (None, today) and crossed(
                experiment.get("previous_probability"), experiment.get("probability"), limit
            ):
                probability = probability_text(experiment["probability"], limit)
                add(fund, "実験モデルの参考情報",
                    f"20営業日待てば安く買えた確率 {probability}。判断と注文はご自身で。")

    for kind in ("levels", "drops"):
        for rule in rules.get(kind, []):
            count += 1
            fund = funds.get(rule.get("fund_id"))
            if fund is None:
                continue
            quote_kind = rule.get("kind")
            quote = price_quote(fund, quote_kind)
            quote_date = source_date(quote)
            oldest_date = prior_us_session + timedelta(days=1) if quote_kind == "index" else prior_weekday
            if quote_date is not None and quote_date < oldest_date:
                continue
            # 遅れた朝の回では、今日の基準価額が公表済みのことがある。翌朝の回に 1 回だけ知らせる。
            if quote_kind != "index" and quote_date is not None and quote_date >= today:
                continue
            if kind == "levels":
                limit = rule.get("value") if rule.get("op") == "<=" else None
            else:
                reference, pct = rule.get("reference_value"), rule.get("pct")
                limit = reference * (1 - pct / 100) if number(reference) and number(pct) else None
            if crossed(quote.get("previous_value"), quote.get("value"), limit):
                name = "指数" if rule["kind"] == "index" else "基準価額"
                add(fund, "価格の条件", f"{name}が設定した条件に達しました。判断と注文はご自身で。")

    reminders = set()
    # 金曜の実行では土曜と日曜に当たる通知も扱う。
    reminder_offsets = range(3 if today.weekday() == 4 else 1)
    for rule in rules.get("dates", []):
        count += 1
        fund = funds.get(rule.get("fund_id"))
        if fund is None or today.weekday() >= 5:
            continue
        planned = date.fromisoformat(rule["date"])
        remaining = (planned - today).days
        days_before = rule.get("days_before", [])
        if any(remaining - offset in days_before for offset in reminder_offsets):
            key = (fund["id"], planned, rule["label"])
            if key not in reminders:
                reminders.add(key)
                add(fund, "予定日の確認", f"{rule['label']}の購入予定日 {planned}。注文済みなら不要です。")

    year_end = rules.get("year_end", {})
    for fund_id in dict.fromkeys(year_end.get("fund_ids", [])):
        count += 1
        fund = funds.get(fund_id)
        last = (fund or {}).get("settlement", {}).get("last_order_date")
        if last and is_business_day(today):
            remaining = business_days_between(today, date.fromisoformat(last))
            if remaining in year_end.get("days_before", []):
                add(fund, "年内受渡の確認",
                    f"最終注文日（推定）まで残り {remaining} 国内営業日です。公式画面で確認してください。")
    return count, messages


def signing_key(private_key, subject):
    from py_vapid import Vapid

    url = urlsplit(subject)
    if url.scheme != "https" or not url.hostname or url.username is not None or url.fragment:
        raise ValueError
    # py-vapid's strict subject check excludes HTTPS URLs that have a path.
    return Vapid(Vapid.from_string(private_key).private_key, conf={"no-strict": True})


def main(argv=None, *, sender=None, today=None):
    started = time.monotonic()
    parser = argparse.ArgumentParser()
    actions = parser.add_mutually_exclusive_group(required=True)
    actions.add_argument("--send", action="store_true")
    actions.add_argument("--dry-run", type=Path)
    parser.add_argument("--data", type=Path, default=ROOT / "site/data")
    args = parser.parse_args(argv)
    # 公開リポジトリの Actions のログは誰でも読める。件数を出すと、通知の条件を満たした日
    # (買う予定の日や目安に達した日)が分かるので、出すのは成否だけにする。
    status = "skipped"
    problems = set()
    try:
        if args.dry_run and os.getenv("GITHUB_ACTIONS", "").lower() == "true":
            raise PermissionError
        raw_config = os.getenv("PUSH_CONFIG")
        private_key = os.getenv("VAPID_PRIVATE_KEY")
        if not raw_config or (args.send and not private_key):
            return 0
        config = json.loads(raw_config)
        if config.get("v") != 1:
            raise ValueError
        subscriptions = config["subscriptions"]
        latest = json.loads((args.data / "latest.json").read_text(encoding="utf-8"))
        if args.send and latest.get("run_kind") != "morning":
            return 0
        _, messages = notifications(config["rules"], latest, today or datetime.now(JST).date())
        if args.dry_run:
            with args.dry_run.open("x", encoding="utf-8") as output:
                json.dump(messages, output, ensure_ascii=False, indent=2)
                output.write("\n")
        elif messages:
            app_config = json.loads((ROOT / "site/app-config.json").read_text(encoding="utf-8"))
            subject = os.getenv("VAPID_SUBJECT") or app_config["site_url"]
            if sender is None:
                from pywebpush import webpush

                private_key = signing_key(private_key, subject)
                sender = webpush
            for subscription in subscriptions:
                for message in messages:
                    try:
                        # Third-party diagnostics can contain endpoints and credentials.
                        previous_log_level = logging.root.manager.disable
                        try:
                            logging.disable(sys.maxsize)
                            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                                sender(subscription_info=subscription, data=json.dumps(message, ensure_ascii=False),
                                       vapid_private_key=private_key, vapid_claims={"sub": subject},
                                       ttl=12 * 60 * 60, timeout=30)
                        finally:
                            logging.disable(previous_log_level)
                    except Exception as error:
                        expired = getattr(getattr(error, "response", None), "status_code", None) in (404, 410)
                        problems.add("expired" if expired else type(error).__name__)
        status = "ok"
    except Exception as error:
        problems.add(type(error).__name__)
    finally:
        if problems:
            status = "error"
        if args.send and status != "skipped":
            time.sleep(max(0.0, SEND_SECONDS - (time.monotonic() - started)))
        # 待ったあとにまとめて出す(途中で出すと、その行の時刻が残る)。
        # 同じ種類は 1 回だけ出す(回数から通知の数が分からないようにする)。
        for problem in sorted(problems):
            print(problem, file=sys.stderr)
        print("notify: " + status)
    return int(status == "error")


if __name__ == "__main__":
    sys.exit(main())

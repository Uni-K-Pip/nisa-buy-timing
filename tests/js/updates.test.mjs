import assert from "node:assert/strict";
import test from "node:test";
import { renderToday } from "../../site/js/dashboard.js";
import { defaults } from "../../site/js/storage.js";
import { browser, tick } from "./browser.mjs";

const old = "2026-12-21T07:00:00+09:00";
const current = "2026-12-22T07:00:00+09:00";
const latest = "./data/latest.json";
const calendar = "./data/calendar.json";
const push = "./data/push.json";
const series = "./data/series/f.json";
const backtest = "./data/backtest/f.json";
const ml = "./data/ml/f.json";
const fund = { id: "f", name: "試験用", series_kind: "nav", ml: { note: "今日の注記" } };
function files(stamp = current) {
  return {
    [latest]: { generated_at: stamp, default_watch: ["f"], funds: [fund] },
    [series]: { generated_at: stamp, series_kind: "proxy", dates: ["2026-12-01"], value: [1], score: [69.996] },
    [backtest]: { generated_at: stamp, grid: [] },
    [ml]: { generated_at: stamp, valid: false },
    [calendar]: { JP: [], NYSE: [], years: [2026] },
    [push]: { vapid_public_key: null },
  };
}

let instance = 0;
async function start(data) {
  const app = browser(data);
  await import("../../site/js/app.js?update=" + ++instance);
  return { ...app, count: path => app.calls.filter(item => item === path).length };
}

test("系列自身の凡例と更新差の警告", async () => {
  const data = files();
  data[series].generated_at = old;
  const { tab, view, count } = await start(data);
  tab("chart");
  await tick();
  assert.match(view.textContent, /代理系列/);
  assert.match(view.textContent, /2026-12-21 07:00.*今日.*2026-12-22 07:00.*スコア 69/);
  tab("chart");
  await tick();
  for (const path of [latest, calendar, push, series]) assert.equal(count(path), 2);
});

test("新しい系列への追従と再試行の上限", async () => {
  const data = files(old);
  const { tab, view, count } = await start(data);
  Object.assign(data, files());
  tab("chart");
  await tick();
  assert.equal(count(latest), 2);
  assert.doesNotMatch(view.textContent, /違う更新分/);
  tab("today");
  assert.match(view.textContent, /2026-12-22 07:00/);
});

test("更新日時がない旧系列の再取得", async () => {
  const data = files();
  let attempt = 0;
  const { tab, view, count } = await start(path => path === series && !attempt++
    ? { ...data[series], generated_at: undefined } : data[path]);
  tab("chart");
  await tick();
  assert.equal(count(series), 2);
  assert.doesNotMatch(view.textContent, /違う更新分|更新日時が不明/);
});

test("検証とMLの更新差と注記", async () => {
  const data = files();
  data[backtest].generated_at = old;
  delete data[ml].generated_at;
  const { tab, view, count, notify } = await start(data);
  tab("verify");
  await tick();
  assert.doesNotMatch(view.textContent, /今日の注記/);
  assert.match(view.textContent, /2026-12-21 07:00.*2026-12-22 07:00.*買い方を比べる/);
  assert.match(view.textContent, /不明.*2026-12-22 07:00.*機械学習の検証/);
  for (const path of [latest, backtest, ml]) assert.equal(count(path), 2);
  Object.assign(data, files());
  notify();
  await tick();
  assert.match(view.textContent, /今日の注記/);
  assert.doesNotMatch(view.textContent, /違う更新分|不明/);
});

test("復帰の5分制限と通知の都度更新", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(old) });
  const data = files(old);
  const { doc, visible, notify, count, view } = await start(data);
  doc.visibilityState = "hidden";
  visible();
  assert.equal(count(latest), 1);
  doc.visibilityState = "visible";
  Object.assign(data, files());
  visible();
  await tick();
  assert.match(view.textContent, /2026-12-22 07:00/);
  t.mock.timers.tick(299999);
  visible();
  await tick();
  assert.equal(count(latest), 2);
  t.mock.timers.tick(1);
  visible();
  await tick();
  notify();
  notify();
  await tick();
  for (const path of [latest, calendar, push]) assert.equal(count(path), 5);
});

test("古い応答・取得失敗と日付変更", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T23:59:00+09:00") });
  const data = files();
  const { visible, notify, view } = await start(data);
  Object.assign(data, files(old));
  visible();
  await tick();
  assert.match(view.textContent, /2026-12-22 07:00/);
  data[latest] = data[calendar] = data[push] = null;
  const first = view.children[0];
  t.mock.timers.tick(60000);
  visible();
  await tick();
  assert.notEqual(first, view.children[0]);
  notify();
  await tick();
  assert.match(view.textContent, /2026-12-22 07:00/);
});

test("編集中は入力を残し終了後に新しい値を表示", async () => {
  const data = files(old);
  const { tab, view, notify, count } = await start(data);
  tab("plan");
  view.find("button", /新しい計画/).click();
  const form = view.find("form");
  form.find("input").value = "入力中";
  Object.assign(data, files());
  notify();
  await tick();
  assert.equal(count(latest), 2);
  assert.equal(view.find("form"), form);
  assert.equal(form.find("input").value, "入力中");
  form.find("button", /編集を閉じる/).click();
  tab("today");
  assert.match(view.textContent, /2026-12-22 07:00/);
});

test("計画の編集を残したまま別の画面にいても、その画面は新しい値になる", async () => {
  const data = files(old);
  const { tab, view, notify } = await start(data);
  tab("plan");
  view.find("button", /新しい計画/).click();
  tab("today");
  Object.assign(data, files());
  notify();
  await tick();
  assert.match(view.textContent, /2026-12-22 07:00/);
});

test("設定の画面は、更新があっても入力の途中で描き直さない", async () => {
  const data = files(old);
  const { tab, view, notify } = await start(data);
  tab("settings");
  const output = view.find("textarea");
  Object.assign(data, files());
  notify();
  await tick();
  assert.equal(view.find("textarea"), output);
});

test("更新時の系列キャッシュ破棄", async () => {
  const data = files(old);
  const { view, tab, count, notify } = await start(data);
  tab("chart");
  await tick();
  Object.assign(data, files());
  data[series].score = [80];
  notify();
  await tick();
  assert.match(view.textContent, /スコア 80/);
  assert.equal(count(series), 2);
});

test("スコア小数2桁の切り捨て", () => {
  browser({});
  for (const [value, expected] of [[69.996, "69.99"], [79.99999999999999, "79.99"], [82.3, "82.3"],
    [0.29, "0.29"], [0.009, "0"], [100, "100"]]) {
    const nodes = renderToday({ today: "2026-12-22", funds: [{ ...fund, score: { value } }], state: { watch: ["f"], plans: [] },
      selection: {} });
    assert.ok(nodes.at(-1).textContent.includes("スコアの正確な値は " + expected + " / 100。"), String(value));
  }
});

test("土日の前倒し案内", async () => {
  const { view, tab } = await start(files());
  tab("settings");
  assert.ok(view.textContent.includes("購入予定日の前日と当日（土日に当たるときは直前の平日）"));
});

test("復帰の5分以内でも9時をまたげば警告を表示", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T08:59:00+09:00") });
  const { visible, view, count } = await start(files(old));
  visible();
  await tick();
  assert.doesNotMatch(view.textContent, /今日の朝の更新はまだ/);
  t.mock.timers.tick(60000);
  visible();
  await tick();
  assert.match(view.textContent, /今日の朝の更新はまだ/);
  assert.equal(count(latest), 2);
});

test("通信が切れても表示中の系列を残す", async () => {
  const data = files();
  data[series].generated_at = old;
  const { view, tab, notify } = await start(data);
  tab("chart");
  await tick();
  assert.match(view.textContent, /スコア 69/);
  data[latest] = data[series] = null;
  notify();
  await tick();
  assert.match(view.textContent, /2026-12-21 07:00.*スコア 69/);
});

test("今日だけ更新できても直前の図を警告付きで残す", async () => {
  const data = files(old);
  const { view, tab, notify, count } = await start(data);
  tab("chart");
  await tick();
  data[latest] = files()[latest];
  data[series] = null;
  notify();
  await tick();
  assert.match(view.textContent, /2026-12-21 07:00.*2026-12-22 07:00.*スコア 69/);
  assert.equal(count(latest), 3);
});

test("時差のある系列の更新日時もJSTで示す", async () => {
  const data = files();
  data[series].generated_at = "2026-12-20T22:00:00Z";
  delete data[series].series_kind;
  const { view, tab } = await start(data);
  tab("chart");
  await tick();
  assert.match(view.textContent, /2026-12-21 07:00.*2026-12-22 07:00/);
  assert.doesNotMatch(view.textContent, /基準価額|代理系列/);
});

test("取り直した図が手元より古ければ、手元の図を残す", async () => {
  const data = files();
  const { tab, view, notify } = await start(data);
  tab("chart");
  await tick();
  tab("today");
  // 図を見ていない間に 2 回更新されても、前に取れた図を覚えておく。
  for (const stamp of ["2026-12-22T21:30:00+09:00", "2026-12-23T07:00:00+09:00"]) {
    Object.assign(data, files(stamp));
    data[series].generated_at = old;
    notify();
    await tick();
  }
  tab("chart");
  await tick();
  await tick();
  assert.match(view.textContent, /2026-12-22 07:00.*2026-12-23 07:00/);
  assert.doesNotMatch(view.textContent, /2026-12-21/);
});

test("更新の途中で取得に失敗した図も、次に取れれば出す", async () => {
  const data = files(old);
  let fail;
  const { tab, view, notify } = await start(path => path === series && !fail
    ? new Promise((_, reject) => { fail = reject; }) : data[path]);
  tab("chart");
  Object.assign(data, files());
  tab("today");
  notify();
  await tick();
  fail(new Error());
  await tick();
  tab("chart");
  await tick();
  assert.match(view.textContent, /スコア 69/);
});

test("初回の起動で値を取れなくても、取れたら既定の銘柄を出す", async () => {
  const data = {};
  const { view, notify } = await start(data);
  assert.doesNotMatch(view.textContent, /試験用/);
  Object.assign(data, files());
  notify();
  await tick();
  assert.match(view.textContent, /試験用/);
});

test("値を取れない間に読み込んだ空のウォッチ一覧を、既定の銘柄で上書きしない", async () => {
  const data = {};
  const { view, tab, notify } = await start(data);
  tab("settings");
  const file = (function walk(node) {
    if (node.tag === "input" && node.type === "file") return node;
    for (const child of node.children ?? []) { const hit = walk(child); if (hit) return hit; }
  })(view);
  globalThis.confirm = () => true;
  file.files = [{ text: async () => JSON.stringify({ ...defaults(), agreed: true }) }];
  file.dispatchEvent(new Event("change"));
  await tick();
  Object.assign(data, files());
  notify();
  await tick();
  tab("today");
  assert.doesNotMatch(view.textContent, /試験用/);
});

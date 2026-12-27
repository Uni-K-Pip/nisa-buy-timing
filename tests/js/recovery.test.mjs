import assert from "node:assert/strict";
import test from "node:test";
import { defaults, parseBackup } from "../../site/js/storage.js";
import { renderPlans } from "../../site/js/plan-view.js";
import { browser, storage } from "./browser.mjs";

const key = "nbt:v1";
const prefix = key + ":original:";
const originals = () => [...localStorage.items].filter(([name]) => name.startsWith(prefix));
const plan = {
  id: "p", fund_id: "f", title: "", year: null, budget: null, threshold_score: 70,
  pull_forward_score: 85, levels: [], drop_rule: null, official_last_order_date: null, nisa_used_this_year: null,
  installments: [{ id: "r", status: "planned", planned_date: null, amount: null, order_date: null,
    trade_date: null, settle_date: null, note: "" }],
};
const broken = JSON.stringify({ ...defaults(), agreed: true, guide_closed: true, watch: ["f", 3],
  plans: [null, plan, { ...plan, title: "重複" }, { ...plan, id: "q" }],
  notifications: { ...defaults().notifications, plan_dates: false, year_end: "no", ml_probability: 0.2 },
  push_hash: "a".repeat(64) });

test("項目別の復旧と厳格な読み込み", async () => {
  const { loadState, saveState } = await import("../../site/js/storage.js?salvage");
  globalThis.localStorage = storage(broken);
  assert.throws(() => parseBackup(broken));
  const { state } = loadState(["other"]);
  assert.deepEqual(state, { ...defaults(["f"]), agreed: true, guide_closed: true,
    plans: [plan, { ...plan, id: "q" }], push_hash: "a".repeat(64),
    notifications: { ...defaults().notifications, plan_dates: false, ml_probability: 0.2 } });
  assert.equal(localStorage.getItem(key), broken);
  assert.equal(saveState(state), true);
  assert.deepEqual(parseBackup(localStorage.getItem(key)), state);
  assert.equal(originals()[0][1], broken);
});

test("原文の保護と重複防止", async t => {
  const { loadState } = await import("../../site/js/storage.js?original");
  t.mock.method(Date, "now", () => 1);
  globalThis.localStorage = storage();
  const values = ["", " \r\n壊れたデータ ", "null", JSON.stringify({ ...defaults(), v: 2, agreed: true })];
  for (const raw of values) {
    localStorage.setItem(key, raw);
    for (let i = 0; i < 2; i++) assert.deepEqual(loadState(["f"]).state, defaults(["f"]));
  }
  assert.deepEqual(originals().map(([, value]) => value), values);
});

test("控え失敗後の保存停止", async () => {
  const { loadState, saveState } = await import("../../site/js/storage.js?quota");
  globalThis.localStorage = storage(broken);
  const write = localStorage.setItem;
  localStorage.setItem = name => {
    assert.notEqual(name, key);
    throw new Error();
  };
  const { state, available } = loadState();
  localStorage.setItem = write;
  assert.equal(available, false);
  assert.equal(saveState(state), false);
  assert.equal(localStorage.getItem(key), broken);
  assert.equal(state.plans.length, 2);
});

test("控えを先に消しても、読めない元のデータを控えなしで上書きしない", async () => {
  const { discardOriginal, loadState, removeOriginal, saveState } =
    await import("../../site/js/storage.js?discard");
  globalThis.localStorage = storage(broken);
  let { state } = loadState();
  removeOriginal(originals()[0][0]);
  assert.equal(saveState(state), true);
  assert.equal(originals()[0][1], broken);

  // 画面からの削除では、読めた内容を先に保存する。次の起動で控えが復活しない。
  globalThis.localStorage = storage(broken);
  ({ state } = loadState());
  assert.equal(discardOriginal(originals()[0][0], state), true);
  assert.equal(parseBackup(localStorage.getItem(key)).plans.length, 2);
  loadState();
  assert.equal(originals().length, 0);

  // 保存できなければ、控えを残す。
  globalThis.localStorage = storage(broken);
  ({ state } = loadState());
  localStorage.setItem = () => { throw new Error(); };
  assert.equal(discardOriginal(originals()[0][0], state), false);
  assert.equal(originals().length, 1);
});

test("保存を止めたあとに全削除すると、また保存できる", async () => {
  const { clearState, loadState, saveState } = await import("../../site/js/storage.js?reset");
  globalThis.localStorage = storage(broken);
  const write = localStorage.setItem;
  localStorage.setItem = () => { throw new Error(); };
  loadState();
  localStorage.setItem = write;
  assert.equal(saveState(defaults()), false);
  assert.equal(clearState(), true);
  assert.equal(saveState(defaults()), true);
});

test("読み取り失敗後の上書き防止", async () => {
  const { loadState, saveState } = await import("../../site/js/storage.js?read");
  globalThis.localStorage = storage(broken);
  localStorage.getItem = () => { throw new Error(); };
  assert.equal(loadState().available, false);
  assert.equal(saveState(defaults()), false);
  assert.equal(localStorage.items.get(key), broken);
});

test("別の画面で更新した計画の上書き防止", async () => {
  const { loadState, saveState } = await import("../../site/js/storage.js?tabs");
  globalThis.localStorage = storage();
  const { state } = loadState();
  const newer = JSON.stringify({ ...defaults(), plans: [plan] });
  localStorage.setItem(key, newer);
  assert.equal(saveState(state), false);
  assert.equal(localStorage.getItem(key), newer);
});

test("再読込できない値の拒否", async () => {
  const { saveState } = await import("../../site/js/storage.js?bad");
  globalThis.localStorage = storage();
  for (const change of [{ budget: NaN }, { year: 10000 }, { installments: [{ ...plan.installments[0],
    trade_date: "12026-12-23" }] }]) {
    assert.equal(saveState({ ...defaults(), plans: [{ ...plan, ...change }] }), false);
    assert.equal(localStorage.getItem(key), null);
  }
});

test("編集時の日付と金額の検証", () => {
  browser({});
  const context = { state: { plans: [plan] }, funds: [], selection: { draft: plan },
    today: "2026-01-01", persist() { this.written = true; }, render() {} };
  const form = renderPlans(context).at(-1);
  const data = new Map([["fund_id", "f"], ["r_status", "planned"]]);
  globalThis.FormData = class { get(name) { return data.get(name); } };
  for (const [field, label] of [["planned", "予定日"], ["order", "注文日"], ["trade", "約定日"],
    ["settle", "受渡日"], ["amount", "金額"]]) {
    data.set("r_" + field, field === "amount" ? "-1" : "12026-12-23");
    form.dispatchEvent(new Event("submit"));
    assert.equal(context.written, undefined);
    assert.match(form.find("p", /1回目.*(入力|確認|直し)/)?.textContent ?? "", new RegExp(label));
    data.delete("r_" + field);
  }
  form.dispatchEvent(new Event("submit"));
  assert.equal(context.written, true);
});

test("同意後と再起動時の控えの案内・原文出力・削除", async t => {
  const raw = " \r\n" + broken.replace('"agreed":true', '"agreed":false') + "  ";
  const saved = storage(raw);
  const first = browser({}, saved);
  await import("../../site/js/app.js?agree");
  first.agree.click();
  assert.equal(parseBackup(saved.getItem(key)).plans.length, 2);
  assert.match(first.status.textContent, /元のデータ/);
  const { status, view, tab } = browser({}, saved);
  await import("../../site/js/app.js?reopen");
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /設定.*書き出/);
  tab("settings");
  let file;
  t.mock.method(URL, "createObjectURL", blob => { file = blob; return "blob:test"; });
  view.find("button", /元のデータ.*書き出/).click();
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new TextEncoder().encode(raw));
  const before = saved.getItem(key);
  globalThis.confirm = () => false;
  view.find("button", /控え.*削除/).click();
  assert.equal(originals().length, 1);
  globalThis.confirm = () => true;
  view.find("button", /控え.*削除/).click();
  assert.equal(saved.getItem(key), before);
  assert.equal(originals().length, 0);
  assert.equal(status.hidden, true);
});

test("全削除の失敗と再実行", async () => {
  const saved = storage(JSON.stringify({ ...defaults(), agreed: true, plans: [plan] }));
  saved.setItem(prefix + "1", broken);
  saved.setItem("other", "keep");
  const { view, tab, dialog } = browser({}, saved);
  await import("../../site/js/app.js?clear");
  tab("settings");
  let prompt;
  globalThis.confirm = text => { prompt = text; return true; };
  const remove = saved.removeItem;
  saved.removeItem = () => { throw new Error(); };
  view.find("button", /全削除/).click();
  assert.match(view.textContent, /削除できません/);
  assert.match(prompt, /控え/);
  assert.ok(!dialog.open);
  tab("plan");
  assert.ok(view.find("button", /^編集$/));
  saved.removeItem = remove;
  tab("settings");
  view.find("button", /全削除/).click();
  assert.equal(dialog.open, true);
  assert.deepEqual([...saved.items], [["other", "keep"]]);
});

test("保存停止中の同意と書き出し案内", async () => {
  const saved = storage("不正");
  const write = saved.setItem;
  saved.setItem = () => { throw new Error(); };
  const { agree, status } = browser({}, saved);
  await import("../../site/js/app.js?blocked");
  saved.setItem = write;
  agree.click();
  assert.equal(saved.getItem(key), "不正");
  assert.match(status.textContent, /控え.*保存.*書き出/);
});

test("控えを作れなくても、設定から元のデータを書き出せる", async t => {
  // 保存を止めるので、ほかの試験のあとに置く(同じ storage.js を使う)。
  const saved = storage(broken);
  const write = saved.setItem;
  saved.setItem = () => { throw new Error(); };
  const { view, tab } = browser({}, saved);
  await import("../../site/js/app.js?uncopied");
  saved.setItem = write;
  tab("settings");
  let file;
  t.mock.method(URL, "createObjectURL", blob => { file = blob; return "blob:test"; });
  view.find("button", /元のデータ.*書き出/).click();
  assert.equal(await file.text(), broken);
  assert.equal(saved.getItem(key), broken);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarDays, jstToday } from "../../site/js/calendar.js";
import { renderToday } from "../../site/js/dashboard.js";
import { checkPlan, GROWTH_LIMIT } from "../../site/js/plan.js";

const calendar = calendarDays({ JP: ["2026-12-23"] });
const morningWarning = "今日の朝の更新はまだです。";
const priceWarning = "価格データの更新が遅れています。";
const makeNode = () => ({
  children: [],
  setAttribute() {},
  addEventListener() {},
  append(...children) { this.children.push(...children); },
});

function todayText(time, { generatedAt, scoreDate, holidays = calendar, settlement } = {}) {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: makeNode, createElementNS: makeNode };
  try {
    const fund = { id: "example-fund", name: "試験用", score: { date: scoreDate }, settlement };
    const nodes = renderToday({
      latest: { generated_at: generatedAt }, today: jstToday(new Date(time)),
      calendar: holidays, funds: [fund],
      state: { guide_closed: true, watch: [fund.id], plans: [] }, selection: {},
    }, new Date(time));
    const read = node => typeof node === "string" ? node : (node?.children ?? []).map(read).join(" ");
    return nodes.map(read).join(" ");
  } finally {
    globalThis.document = originalDocument;
  }
}

test("営業日の9時から当日7時より前の朝更新を警告する", () => {
  const generatedAt = "2026-12-21T21:59:59Z";
  assert.ok(!todayText("2026-12-22T08:59:59+09:00", { generatedAt }).includes(morningWarning));
  assert.ok(todayText("2026-12-22T09:00:00+09:00", { generatedAt })
    .includes(morningWarning + "2026-12-22 06:59 JSTに作った値を表示しています。"));
  assert.ok(!todayText("2026-12-22T09:00:00+09:00", {
    generatedAt: "2026-12-21T22:00:00Z",
  }).includes(morningWarning));
});

test("朝更新の警告は休業日一覧がなければ土日だけを除く", () => {
  const generatedAt = "2026-12-21T09:00:00+09:00";
  assert.ok(!todayText("2026-12-23T09:00:00+09:00", { generatedAt }).includes(morningWarning));
  assert.ok(!todayText("2026-12-26T09:00:00+09:00", {
    generatedAt, holidays: null,
  }).includes(morningWarning));
  assert.ok(todayText("2026-12-31T09:00:00+09:00", {
    generatedAt, holidays: null,
  }).includes(morningWarning));
});

test("価格の古さは一覧ありで2営業日超、取得失敗時は土日を除き5日超で警告する", () => {
  const time = "2027-01-05T09:00:00+09:00";
  assert.ok(!todayText(time, { scoreDate: "2026-12-30" }).includes(priceWarning));
  assert.ok(todayText(time, { scoreDate: "2026-12-29" }).includes(priceWarning));
  assert.ok(!todayText(time, { scoreDate: "2026-12-29", holidays: null }).includes(priceWarning));
  assert.ok(todayText(time, { scoreDate: "2026-12-28", holidays: null }).includes(priceWarning));
});

test("保存された注文可能日から過去と今日の締切到達後を除く", () => {
  const settlement = {
    order_cutoff_jst: "15:00",
    upcoming_orders: ["2026-12-21", "2026-12-22", "2026-12-24"].map(order_date => ({ order_date })),
  };
  const before = todayText("2026-12-22T14:59:59+09:00", { settlement, holidays: null });
  assert.ok(!before.includes("2026-12-21"));
  assert.ok(before.includes("2026-12-22"));
  const cutoff = todayText("2026-12-22T15:00:00+09:00", { settlement, holidays: null });
  assert.ok(!cutoff.includes("2026-12-22"));
  assert.ok(cutoff.includes("2026-12-24"));
});

test("休業日一覧を取得できなければ計画に警告を1件出す", () => {
  const plan = { installments: [], levels: [] };
  const today = "2026-12-22";
  assert.deepEqual(checkPlan(plan, { today, calendar: null }), [{
    id: null, type: "warning",
    text: "休業日の一覧を取得できないため、注文できる日と年内の枠を確認できません。",
  }]);
  assert.deepEqual(checkPlan(plan, { today, calendar }), []);
});

test("当日の受渡は成長投資枠の未受渡分に足さない", () => {
  const today = "2026-12-22";
  const row = { status: "executed", amount: 1, settle_date: today };
  const plan = { year: 2026, nisa_used_this_year: GROWTH_LIMIT, installments: [row], levels: [] };
  assert.deepEqual(checkPlan(plan, { today, calendar }), []);
  row.settle_date = "2026-12-23";
  assert.equal(checkPlan(plan, { today, calendar }).at(0)?.text, "成長投資枠の年間上限を超えます");
});

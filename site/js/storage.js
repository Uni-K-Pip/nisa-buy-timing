import { parseDay } from "./calendar.js";
import { STATUSES } from "./plan.js";

const KEY = "nbt:v1";
const ORIGINAL = KEY + ":original:";
let lastRaw = null;
let stopped = "";
export const DEFAULT_NOTIFICATIONS = Object.freeze({
  score_at_least: 70, plan_prices: true, plan_dates: true, year_end: true,
  ml_enabled: false, ml_probability: 0.4,
});

export function defaults(watch = []) {
  return { v: 1, agreed: false, guide_closed: false, watch: [...watch], plans: [],
    notifications: { ...DEFAULT_NOTIFICATIONS }, push_hash: null };
}

const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && /^[a-zA-Z0-9-]+$/.test(value);
const optionalDay = value => value === null || parseDay(value) !== null;
const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const yen = value => value === null || (Number.isSafeInteger(value) && value >= 0);
const kind = value => value === "nav" || value === "index";

const dates = { planned_date: "予定日", order_date: "注文日", trade_date: "約定日", settle_date: "受渡日" };

// 読み込みと編集画面の保存で、同じ項目を同じ条件で確かめる。
export function planProblem(plan) {
  if (!plain(plan) || !id(plan.id) || typeof plan.title !== "string") return "計画の基本情報を確認してください。";
  if (!id(plan.fund_id)) return "銘柄を選んでください。";
  if (plan.year !== null && !(Number.isInteger(plan.year) && number(plan.year, 1900, 9999))) {
    return "対象年は1900〜9999年で入力してください。";
  }
  if (!yen(plan.budget)) return "予算を確認してください。";
  if (!yen(plan.nisa_used_this_year)) return "利用済み成長投資枠を確認してください。";
  if (!optionalDay(plan.official_last_order_date)) return "公式の最終注文日を確認してください。";
  if (!number(plan.threshold_score, 0, 100) || !number(plan.pull_forward_score, 0, 100)) {
    return "買う目安のスコアは0〜100で入力してください。";
  }
  if (!Array.isArray(plan.levels) || !plan.levels.every(rule =>
    plain(rule) && kind(rule.kind) && rule.op === "<=" && number(rule.value, 0, Number.MAX_VALUE)
  )) return "価格の条件を確認してください。";
  const drop = plan.drop_rule;
  if (drop !== null && !(plain(drop) && kind(drop.kind) &&
      number(drop.reference_value, 0, Number.MAX_VALUE) && number(drop.pct, 0, 100))) {
    return "下落率の条件を確認してください。";
  }
  if (!Array.isArray(plan.installments)) return "買う日と金額を確認してください。";
  const ids = new Set();
  for (const [i, row] of plan.installments.entries()) {
    const label = (i + 1) + "回目の";
    if (!plain(row) || !id(row.id) || ids.has(row.id) || !STATUSES.includes(row.status) ||
        typeof row.note !== "string") return label + "注文と約定の記録を確認してください。";
    ids.add(row.id);
    if (!yen(row.amount)) return label + "金額を確認してください。";
    for (const [key, name] of Object.entries(dates)) {
      if (!optionalDay(row[key])) return label + name + "を確認してください。年は4桁で入力してください。";
    }
  }
  return null;
}

const bool = value => typeof value === "boolean";
const hash = value => value === null || typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const notificationChecks = {
  score_at_least: value => value === null || number(value, 0, 100),
  plan_prices: bool, plan_dates: bool, year_end: bool, ml_enabled: bool,
  ml_probability: value => number(value, 0, 1),
};

function validState(saved) {
  return plain(saved) && saved.v === 1 && bool(saved.agreed) &&
    (!Object.hasOwn(saved, "guide_closed") || bool(saved.guide_closed)) &&
    Array.isArray(saved.watch) && saved.watch.every(id) &&
    Array.isArray(saved.plans) && saved.plans.every(plan => !planProblem(plan)) &&
    new Set(saved.plans.map(plan => plan.id)).size === saved.plans.length &&
    plain(saved.notifications) && Object.entries(notificationChecks).every(([key, check]) =>
      check(saved.notifications[key])) && hash(saved.push_hash);
}

export function parseBackup(raw) {
  const saved = JSON.parse(raw);
  if (!validState(saved)) throw new Error("設定ファイルの形式が違います。");
  return saved;
}

function recover(saved, watch) {
  const state = defaults(watch);
  if (!plain(saved) || saved.v !== 1) return state;
  if (bool(saved.agreed)) state.agreed = saved.agreed;
  if (bool(saved.guide_closed)) state.guide_closed = saved.guide_closed;
  if (hash(saved.push_hash)) state.push_hash = saved.push_hash;
  if (Array.isArray(saved.watch)) state.watch = saved.watch.filter(id);
  if (plain(saved.notifications)) {
    for (const [key, check] of Object.entries(notificationChecks)) {
      if (check(saved.notifications[key])) state.notifications[key] = saved.notifications[key];
    }
  }
  const ids = new Set();
  for (const plan of Array.isArray(saved.plans) ? saved.plans : []) {
    if (planProblem(plan) || ids.has(plan.id)) continue;
    state.plans.push(plan);
    ids.add(plan.id);
  }
  return state;
}

export function originalKeys() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(ORIGINAL)) keys.push(key);
    }
    return keys.sort();
  } catch {
    return null;
  }
}

export function readOriginal(key) {
  try {
    return key.startsWith(ORIGINAL) ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

// 控えを作れなかったときも、読めない元のデータを画面から取り出せるようにする。
export function uncopiedOriginal() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null || originalKeys()?.some(key => localStorage.getItem(key) === raw)) return null;
    try {
      if (validState(JSON.parse(raw))) return null;
    } catch {
      // JSON でない場合も、元のまま返す。
    }
    return raw;
  } catch {
    return null;
  }
}

function keepOriginal(raw) {
  try {
    const keys = originalKeys();
    if (!keys) return false;
    if (keys.some(key => localStorage.getItem(key) === raw)) return true;
    const base = ORIGINAL + Date.now();
    let key = base;
    for (let i = 1; localStorage.getItem(key) !== null; i++) key = base + "-" + i;
    localStorage.setItem(key, raw);
    return localStorage.getItem(key) === raw;
  } catch {
    return false;
  }
}

export function storageMessage(available) {
  const messages = [];
  if (originalKeys()?.length) {
    messages.push("保存データの一部を読み込めませんでした。元のデータは残してあります。設定から書き出せます。");
  }
  if (stopped || !available) {
    messages.push((stopped || "端末の保存領域を使えません。") + "変更を残すには、設定から書き出してください。");
  }
  return messages.join(" ");
}

export function loadState(watch) {
  let raw;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    stopped = "端末の保存領域を読み込めないため、保存を停止しています。";
    return { state: defaults(watch), available: false };
  }
  lastRaw = raw;
  if (raw === null) return { state: defaults(watch), available: !stopped, first: true };
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    // JSON でない場合も、空文字を含めて元のまま控える。
  }
  if (validState(saved)) return { state: saved, available: !stopped };
  if (!keepOriginal(raw)) stopped = "元のデータの控えを作れなかったため、この画面では保存を停止しています。";
  return { state: recover(saved, watch), available: !stopped };
}

export function saveState(state) {
  try {
    if (stopped || !validState(state)) return false;
    const raw = JSON.stringify(state);
    parseBackup(raw);
    if (localStorage.getItem(KEY) !== lastRaw) {
      stopped = "別の画面で保存データが変わったため、上書きを停止しています。開き直すと、新しい保存データを読み込みます。";
      return false;
    }
    // 控えだけが先に消えていても、読めない元のデータを控えなしで上書きしない。
    const original = uncopiedOriginal();
    if (original !== null && !keepOriginal(original)) return false;
    localStorage.setItem(KEY, raw);
    lastRaw = raw;
    return true;
  } catch {
    return false;
  }
}

export function removeOriginal(key) {
  try {
    if (!key.startsWith(ORIGINAL)) return false;
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  } catch {
    return false;
  }
}

// 控えを消す前に、読めた内容を保存する。元のデータが残ったままだと、次の起動でまた控えができる。
export function discardOriginal(key, state) {
  const copy = readOriginal(key);
  try {
    if (copy !== null && copy === localStorage.getItem(KEY) && !saveState(state)) return false;
  } catch {
    return false;
  }
  return removeOriginal(key);
}

export function clearState() {
  try {
    const keys = originalKeys();
    if (!keys || !keys.every(removeOriginal)) return false;
    localStorage.removeItem(KEY);
    if (localStorage.getItem(KEY) !== null) return false;
    lastRaw = null;
    // 守る元のデータがなくなったので、止めていた保存を再開する。
    stopped = "";
    return true;
  } catch {
    return false;
  }
}

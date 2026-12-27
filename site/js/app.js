import { calendarDays, jstToday } from "./calendar.js";
import { renderChart, renderToday, renderVerify } from "./dashboard.js";
import { renderPlans } from "./plan-view.js";
import { renderSettings } from "./settings.js";
import { loadState, saveState, storageMessage } from "./storage.js";
import { getJSON, heading } from "./ui.js";

const view = document.querySelector("#view");
const warning = document.querySelector("#storage-status");
const tabs = [...document.querySelectorAll("[data-tab]")];
const disclaimer = document.querySelector("#disclaimer");
const titles = { today: "今日", chart: "チャート", plan: "計画", verify: "検証", settings: "設定" };
const views = { today: renderToday, chart: renderChart, plan: renderPlans, verify: renderVerify, settings: renderSettings };
let tab = "today";
let drawing;

function showDisclaimer() {
  if (!disclaimer.open) disclaimer.showModal();
}

function storageStatus() {
  warning.textContent = storageMessage(saved.available);
  warning.hidden = !warning.textContent;
}

function load(path) {
  return getJSON(path).catch(() => null);
}

function loadData() {
  return Promise.all([load("./data/latest.json"), load("./data/calendar.json"), load("./data/push.json")]);
}

const serviceWorker = navigator.serviceWorker?.register("./sw.js").catch(() => null) ?? Promise.resolve(null);
const initial = Promise.all([loadData(), load("./app-config.json")]);
navigator.serviceWorker?.addEventListener("message", async event => {
  if (event.data?.type !== "refresh") return;
  await initial;
  refresh();
});
const [[latest, calendar, push], appConfig] = await initial;
const saved = loadState(latest?.default_watch);
const context = {
  latest, funds: latest?.funds ?? [], calendar: calendar ? calendarDays(calendar) : null,
  calendarYears: calendar?.years, push, appConfig, serviceWorker, state: saved.state, today: jstToday(),
  selection: { years: 1, verifyPeriod: "all" }, render, showDisclaimer, showTab, refresh,
  dataCache: new Map(), retried: new Set(),
  persist() {
    saved.available = saveState(this.state);
    storageStatus();
  },
  replaceState(state, alreadyCleared) {
    this.state = state;
    // 読み込んだ設定の空の一覧に、あとから既定の銘柄を入れない。
    saved.first = alreadyCleared === true;
    this.selection = { years: 1, verifyPeriod: "all" };
    if (alreadyCleared === undefined) this.persist();
    else saved.available = alreadyCleared;
  },
};

let request = 0;
let applied = 0;
let lastVisible = -Infinity;

function redraw() {
  context.today = jstToday();
  // 計画の編集中と設定の画面は、入力途中の文字やコピー用の欄を消さないよう、次に描くときに反映する。
  if (tab === "settings" || tab === "plan" && context.selection.draft) return;
  render();
}

async function refresh(retry) {
  const sequence = ++request;
  const [next, holidays, notifications] = await loadData();
  const stamp = Date.parse(next?.generated_at);
  const previous = Date.parse(context.latest?.generated_at);
  const newer = Number.isFinite(stamp) && (!Number.isFinite(previous) || stamp > previous);
  if (sequence < applied && !newer) return;
  applied = Math.max(applied, sequence);
  if (Number.isFinite(stamp) && (newer || stamp === previous) && Array.isArray(next.funds)) {
    if (!context.latest && saved.first && !context.state.watch.length && next.default_watch?.length) {
      // 初回の起動で値を取れなかったときは、最初に取れた値で既定の銘柄を出す。
      context.state.watch = [...next.default_watch];
      if (context.state.agreed) context.persist();
    }
    if (next.generated_at !== context.latest?.generated_at) {
      context.latest = next;
      context.funds = next.funds;
      // 通信できなければ一つ前の図を更新日時の注意付きで表示する。
      context.previousCache = new Map([...(context.previousCache ?? []), ...context.dataCache]);
      context.dataCache = new Map();
      context.retried.clear();
    }
    if (holidays) {
      context.calendar = calendarDays(holidays);
      context.calendarYears = holidays.years;
    }
    if (notifications) context.push = notifications;
  }
  if (retry) {
    // 描き直しても同じ不一致で再試行を繰り返さない。
    for (const [path, result] of retry) {
      context.retried.add(path);
      context.dataCache.set(path, result);
    }
  } else {
    // 通知や画面復帰では、不一致が続くものだけ再取得を許す。
    context.retried.clear();
  }
  redraw();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastVisible >= 5 * 60_000) {
    lastVisible = now;
    refresh();
  } else if (tab === "today" || context.today !== jstToday()) redraw();
});

function render() {
  storageStatus();
  const active = view.contains(document.activeElement) ? document.activeElement : null;
  const segment = active?.dataset.segment;
  const group = active?.parentElement?.getAttribute("aria-label");
  for (const panel of view.querySelectorAll("[data-details-key]")) {
    context.selection.details?.set(panel.dataset.detailsKey, panel.open);
  }
  drawing?.abort();
  drawing = new AbortController();
  context.renderSignal = drawing.signal;
  context.today = jstToday();
  view.replaceChildren(heading(titles[tab]), ...views[tab](context).filter(Boolean));
  if (segment !== undefined) {
    [...view.querySelectorAll("[data-segment]")].find(control =>
      control.dataset.segment === segment && control.parentElement.getAttribute("aria-label") === group)?.focus();
  }
}

function showTab(next) {
  tab = next;
  tabs.forEach(item => {
    if (item.dataset.tab === tab) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  render();
  view.querySelector("h1").focus();
  window.scrollTo(0, 0);
}

for (const control of tabs) {
  control.addEventListener("click", () => showTab(control.dataset.tab));
}
disclaimer.addEventListener("cancel", event => event.preventDefault());
document.querySelector("#agree").addEventListener("click", () => {
  context.state.agreed = true;
  context.persist();
  disclaimer.close();
});

render();
if (!context.state.agreed) showDisclaimer();

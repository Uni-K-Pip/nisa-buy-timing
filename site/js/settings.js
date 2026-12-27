import { copyPayload, payloadHash, publicKeyBytes } from "./push.js";
import { clearState, defaults, discardOriginal, originalKeys, parseBackup, readOriginal, uncopiedOriginal } from "./storage.js";
import { button, card, checkboxRow, chip, el, field, icon, input, paragraph } from "./ui.js";

function download(raw, name) {
  const blob = new Blob([raw], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pushStep(number, title, badge, ...children) {
  return el("li", { class: "push-step" },
    el("div", { class: "section-heading" },
      el("h3", {}, el("span", { class: "step-number" }, number), " ", title), badge),
    ...children);
}

function pushSection(context) {
  let subscription = null;
  let registration = null;
  const output = el("textarea", { readonly: true, rows: 7, "aria-label": "コピー用の通知設定", hidden: true });
  const status = el("p", { role: "status" });
  const remote = el("p", { class: "notice warning", role: "status", hidden: true });
  const operation = el("p", { role: "status" });
  const rules = context.state.notifications;
  let hashCheck = 0;

  async function refreshHash() {
    const request = ++hashCheck;
    const before = context.state.push_hash;
    if (!before) {
      remote.hidden = true;
      return;
    }
    let matches = false;
    try {
      matches = subscription && before === await payloadHash(copyPayload(subscription, context.state));
    } catch {
      // If hashing is unavailable, ask the user to copy the current configuration again.
    }
    if (request !== hashCheck || before !== context.state.push_hash) return;
    remote.textContent = "通知の設定が古くなっています。購読を確認し、必要に応じて Secret を貼り直してください。";
    remote.hidden = Boolean(matches);
  }

  function applyRules() {
    context.persist();
    output.hidden = true;
    output.value = "";
    refreshHash();
  }

  function checkbox(label, key) {
    const element = input(key, "", { type: "checkbox", checked: rules[key] });
    element.addEventListener("change", () => { rules[key] = element.checked; applyRules(); });
    return checkboxRow(label, element);
  }

  function numeric(label, key, range, factor = 1) {
    const element = input(key, rules[key] === null ? null : rules[key] * factor, {
      type: "number", min: 0, max: range, step: "any",
    });
    element.addEventListener("change", () => {
      if (!element.checkValidity() || (!element.value && key !== "score_at_least")) {
        element.value = rules[key] === null ? "" : rules[key] * factor;
        return;
      }
      rules[key] = element.value ? element.valueAsNumber / factor : null;
      applyRules();
    });
    return field(label, element);
  }

  const subscribe = button("通知を有効にする", async () => {
    subscribe.disabled = true;
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: publicKeyBytes(context.push.vapid_public_key),
      });
      status.textContent = "この端末で購読しました。「通知の設定をコピー」で GitHub に登録できます。";
    } catch {
      status.textContent = "通知を有効にできませんでした。端末の通知許可やホーム画面から開いているかを確認してください。";
    }
    updateControls();
  }, "primary");

  async function rememberCopy(payload) {
    try {
      context.state.push_hash = await payloadHash(payload);
      context.persist();
      refreshHash();
    } catch {
      operation.textContent += " この環境では変更の検出が使えません。";
    }
  }

  const copy = button("通知の設定をコピー", async () => {
    const payload = copyPayload(subscription, context.state);
    try {
      if (!navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(payload);
      operation.textContent = "コピーしました。PUSH_CONFIG に貼り付けてください。";
      rememberCopy(payload);
    } catch {
      output.value = payload;
      output.hidden = false;
      output.focus();
      output.select();
      operation.textContent = "下の欄からコピーして PUSH_CONFIG に貼り付けてください。";
    }
  });
  output.addEventListener("copy", () => {
    if (output.selectionStart === 0 && output.selectionEnd === output.value.length) rememberCopy(output.value);
  });

  const unsubscribe = button("この端末の購読を解除", async () => {
    try {
      await subscription.unsubscribe();
      subscription = await registration.pushManager.getSubscription();
      status.textContent = subscription ? "購読の解除を確認できませんでした。"
        : "この端末の購読を解除しました。GitHub の Secret からも、この端末の購読を削除してください。";
    } catch {
      status.textContent = "購読を解除できませんでした。";
    }
    output.hidden = true;
    output.value = "";
    updateControls();
  });

  function updateControls() {
    subscribe.disabled = !registration?.pushManager || !context.push?.vapid_public_key || Boolean(subscription);
    copy.disabled = unsubscribe.disabled = !subscription;
    refreshHash();
  }

  updateControls();
  status.textContent = "購読の状態を確認しています。";
  context.serviceWorker.then(async worker => {
    try {
      registration = worker;
      subscription = await registration?.pushManager?.getSubscription() ?? null;
      if (subscription) status.textContent = "この端末は購読済みです。";
      else if (!context.push?.vapid_public_key) {
        status.textContent = "公開鍵がありません。scripts/setup_push.py を実行してから Pages を再生成してください。";
      } else if (!registration?.pushManager) status.textContent = "この環境では Web Push を使えません。";
      else status.textContent = "通知を有効にするには端末の通知許可が必要です。";
    } catch {
      registration = null;
      status.textContent = "購読情報を取得できませんでした。";
    }
    updateControls();
  });

  const repo = context.appConfig?.repo;
  const github = typeof repo === "string" && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)
    ? el("a", { href: "https://github.com/" + repo + "/settings/secrets/actions", target: "_blank", rel: "noopener noreferrer" },
      "GitHub の Actions Secrets を開く") : null;
  const subscriptionBadge = chip("確認中");
  const ruleBadge = chip("");
  const copyBadge = chip("");
  function showRuleStatus() {
    ruleBadge.textContent = rules.score_at_least !== null || rules.plan_prices ||
      rules.plan_dates || rules.year_end || rules.ml_enabled ? "条件を選択済み" : "条件なし";
  }
  function showPushStatus() {
    subscriptionBadge.textContent = !unsubscribe.disabled ? "購読済み" :
      status.textContent === "購読の状態を確認しています。" ? "確認中" : "購読なし";
    copyBadge.textContent = !context.state.push_hash ? "未コピー" : !remote.hidden ? "コピーし直す" :
      remote.textContent ? "最後のコピーと一致" : "確認中";
  }
  const controls = el("div", {},
    el("div", { class: "fields" },
      numeric("通知するスコア（空欄で無効）", "score_at_least", 100),
      numeric("ML の確率がこの値以下（%）", "ml_probability", 100, 100)),
    checkbox("計画に登録した価格・下落率の条件", "plan_prices"),
    checkbox("購入予定日の前日と当日（土日に当たるときは直前の平日）", "plan_dates"),
    checkbox("年内受渡の最終注文日まで5・1国内営業日", "year_end"),
    checkbox("検証で有効な実験モデルの通知", "ml_enabled"));
  controls.addEventListener("change", showRuleStatus);
  showRuleStatus();
  showPushStatus();
  const observer = new MutationObserver(showPushStatus);
  observer.observe(unsubscribe, { attributes: true, attributeFilter: ["disabled"] });
  observer.observe(status, { childList: true });
  observer.observe(remote, { childList: true, attributes: true, attributeFilter: ["hidden"] });
  context.renderSignal?.addEventListener("abort", () => observer.disconnect(), { once: true });
  return card(el("h2", {}, "通知"),
    el("ol", { class: "push-steps" },
      pushStep("1", "この端末で通知を有効にする", subscriptionBadge, status,
        el("div", { class: "actions" }, subscribe, unsubscribe),
        paragraph("iOS ではホーム画面に追加したアプリから通知を有効にしてください。", "secondary")),
      pushStep("2", "知らせてほしい条件を選ぶ", ruleBadge, controls),
      pushStep("3", "設定をコピーして GitHub に登録する", copyBadge,
        el("div", { class: "actions" }, copy),
        paragraph("GitHub の Settings → Secrets and variables → Actions → New repository secret で名前を PUSH_CONFIG にし、コピーした設定を貼り付けます。"),
        github ? el("p", { class: "action-link" }, github) : null,
        paragraph("コピーされる内容に、金額と計画名は含まれません。予定日と価格の条件は含まれます。", "secondary"),
        remote, operation, output)));
}

function dataLocations() {
  const locations = [
    ["device", "この端末だけ", "購入計画、金額、購入記録、ウォッチする銘柄、通知の条件。"],
    ["globe", "だれでも見られる（公開）", "投信の価格、スコア、検証結果。どの利用者にも同じ内容で、あなたの情報は入りません。"],
    ["lock", "あなたが GitHub に貼ったときだけ", "通知の購読情報と条件（金額と計画名は含みません）。GitHub の Secret として暗号化されます。"],
  ];
  return card(el("h2", {}, "データの置き場所"),
    el("ul", { class: "data-locations" }, ...locations.map(([symbol, title, text]) =>
      el("li", {}, icon(symbol), el("div", {}, el("strong", {}, title), paragraph(text))))),
    paragraph("このアプリが行う通信は、表示用のデータの読み込みだけです（通知を有効にしたときは、端末の通知サービスへの登録が加わります）。解析タグや広告はありません。", "secondary"));
}

export function renderSettings(context) {
  const watch = card(el("h2", {}, "ウォッチする銘柄"));
  for (const fund of context.funds) {
    const control = input("watch", fund.id, { type: "checkbox", checked: context.state.watch.includes(fund.id) });
    watch.append(checkboxRow(fund.name, control));
    control.addEventListener("change", () => {
      context.state.watch = control.checked ? [...context.state.watch, fund.id] :
        context.state.watch.filter(id => id !== fund.id);
      context.persist();
      context.render();
    });
  }
  if (!context.funds.length) watch.append(paragraph("銘柄データがありません。"));

  const file = input("backup", "", { type: "file", accept: "application/json,.json" });
  const feedback = el("p", { role: "status" });
  file.addEventListener("change", async () => {
    const selected = file.files[0];
    if (!selected) return;
    try {
      const saved = parseBackup(await selected.text());
      if (!confirm("この端末の設定と計画を読み込んだ内容で置き換えますか？")) return;
      context.replaceState(saved);
      context.render();
    } catch {
      feedback.textContent = "設定ファイルを読み込めませんでした。書き出した JSON ファイルを選んでください。";
    } finally {
      file.value = "";
    }
  });
  const originals = (originalKeys() ?? []).map((key, i) => {
    const label = "元のデータの控え " + (i + 1);
    return el("div", { class: "actions" },
      button(label + " を書き出す", () => {
        const raw = readOriginal(key);
        if (raw === null) feedback.textContent = "控えを読み込めませんでした。";
        else download(raw, "nbt-original-" + (i + 1) + ".json");
      }),
      button(label + " だけを削除", () => {
        if (!confirm(label + " だけを削除しますか？ 現在の設定と購入計画は残ります。")) return;
        if (!discardOriginal(key, context.state)) {
          feedback.textContent = "控えを削除できませんでした。";
          return;
        }
        context.render();
      }, "danger"));
  });
  const uncopied = uncopiedOriginal();
  if (uncopied !== null) {
    originals.push(el("div", { class: "actions" },
      button("読み込めなかった元のデータを書き出す", () => download(uncopied, "nbt-original.json"))));
  }
  const clear = button("端末のデータを全削除", () => {
    if (!confirm("この端末のウォッチ、設定、購入計画と、元のデータの控えをすべて削除しますか？")) return;
    if (!clearState()) {
      feedback.textContent = "端末のデータをすべて削除できませんでした。";
      return;
    }
    context.replaceState(defaults(context.latest?.default_watch), true);
    context.render();
    context.showDisclaimer();
  }, "danger");

  const sources = context.latest?.sources ?? [];
  return [
    watch, pushSection(context), dataLocations(),
    card(el("h2", {}, "この端末のデータ"),
      el("div", { class: "actions" }, button("JSON に書き出す", () =>
        download(JSON.stringify(context.state, null, 2), "nbt-settings.json")), clear),
      ...originals,
      field("書き出した JSON を読み込む", file), feedback),
    card(el("h2", {}, "アプリについて"),
      el("div", { class: "actions" }, button("注意書きを表示", context.showDisclaimer),
        button("画面の見方を表示", () => {
          context.state.guide_closed = false;
          context.persist();
          context.showTab("today");
        })),
      el("h3", {}, "データ元"),
      sources.length ? el("ul", { class: "source-links" }, ...sources.map(source =>
        el("li", {}, el("a", { href: source.url, target: "_blank", rel: "noopener noreferrer" }, source.name))))
        : paragraph("データを取得すると表示します。")),
  ];
}

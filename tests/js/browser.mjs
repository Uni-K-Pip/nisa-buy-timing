// 画面の文言と、利用者の操作で起きる変更だけを確かめる。
export class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
  }
  get textContent() { return this.children.map(child => child.textContent ?? child).join(""); }
  set textContent(text) { this.replaceChildren(text); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  find(tag, label) {
    if (this.tag === tag && (!label || label.test(this.textContent))) return this;
    for (const child of this.children) {
      const found = child.find?.(tag, label);
      if (found) return found;
    }
  }
  click() { this.dispatchEvent(new Event("click")); }
  querySelectorAll() { return []; }
  querySelector(tag) { return this.find(tag); }
  contains() { return false; }
  focus() {}
  remove() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
}

export function storage(raw) {
  const items = new Map();
  if (raw !== undefined) items.set("nbt:v1", raw);
  return {
    items, get length() { return items.size; },
    key: i => [...items.keys()][i] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  };
}

export const tick = () => new Promise(resolve => setImmediate(resolve));

export function browser(data, saved = storage()) {
  const view = new Element("main");
  const status = new Element("p");
  const agree = new Element("button");
  const dialog = new Element("dialog");
  const tabs = ["today", "chart", "plan", "verify", "settings"].map(tab => {
    const item = new Element("button");
    item.dataset.tab = tab;
    return item;
  });
  const worker = new EventTarget();
  worker.register = async () => null;
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible", body: new Element("body"),
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    querySelectorAll: () => tabs, getElementById: () => null,
    querySelector: key => ({ "#view": view, "#storage-status": status, "#agree": agree, "#disclaimer": dialog })[key],
  });
  const calls = [];
  Object.assign(globalThis, {
    document: doc, window: { scrollTo() {} }, localStorage: saved,
    MutationObserver: class { observe() {} disconnect() {} },
    fetch: async path => {
      calls.push(path);
      const value = typeof data === "function" ? await data(path) : data[path];
      return { ok: value != null, json: async () => structuredClone(value) };
    },
  });
  navigator.serviceWorker = worker;
  return {
    view, status, agree, dialog, calls, doc,
    tab: name => tabs.find(item => item.dataset.tab === name).click(),
    visible: () => doc.dispatchEvent(new Event("visibilitychange")),
    notify: () => worker.dispatchEvent(new MessageEvent("message", { data: { type: "refresh" } })),
  };
}

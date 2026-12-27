import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../site/sw.js", import.meta.url), "utf8");
const scope = "https://example.com/app/";

function loadWorker({ clients, caches, fetch } = {}) {
  const handlers = new Map();
  runInNewContext(source, {
    URL, Response, caches, fetch,
    self: {
      registration: { scope },
      clients,
      addEventListener: (type, handler) => handlers.set(type, handler),
    },
  });
  return handlers;
}

test("通知を押すと開いているアプリを前面に出し更新を伝える", async () => {
  const calls = [];
  const handlers = loadWorker({
    clients: {
      matchAll: async () => [
        { url: "https://example.com/elsewhere/" },
        {
          url: scope,
          focus: async () => calls.push("focus"),
          postMessage: message => calls.push(JSON.stringify(message)),
        },
      ],
      openWindow: async () => assert.fail("アプリは起動済み"),
    },
  });
  let completion;
  handlers.get("notificationclick")({
    notification: { close: () => calls.push("close") },
    waitUntil: promise => { completion = promise; },
  });
  await completion;
  assert.deepEqual(calls, ["close", "focus", '{"type":"refresh"}']);
});

test("通知を押したときアプリが開いていなければ新しく開く", async () => {
  const calls = [];
  const handlers = loadWorker({
    clients: {
      matchAll: async () => [],
      openWindow: async url => calls.push(url),
    },
  });
  let completion;
  handlers.get("notificationclick")({
    notification: { close: () => calls.push("close") },
    waitUntil: promise => { completion = promise; },
  });
  await completion;
  assert.deepEqual(calls, ["close", scope]);
});

test("前面化できなくても更新を伝える", async () => {
  let refreshed = false;
  const handlers = loadWorker({
    clients: { matchAll: async () => [{
      url: scope, focus: async () => { throw new Error(); },
      postMessage: message => { refreshed = message.type === "refresh"; },
    }] },
  });
  let completion;
  handlers.get("notificationclick")({
    notification: { close() {} }, waitUntil: promise => { completion = promise; },
  });
  await completion.catch(() => {});
  assert.equal(refreshed, true);
});

for (const [name, status] of [
  ["データ取得はネットワークを優先し成功した応答をキャッシュする", 200],
  ["データの応答が503ならキャッシュを返す", 503],
  ["データの通信に失敗したらキャッシュを返す", null],
]) {
  test(name, async () => {
    const calls = [];
    const request = new Request(new URL("./data/latest.json", scope));
    const cached = new Response("{}");
    const fresh = status === null ? null : new Response('{"schema":1}', { status });
    const handlers = loadWorker({
      caches: {
        open: async () => ({
          match: async key => {
            assert.equal(key, request);
            calls.push("match");
            return cached;
          },
          put: async (key, response) => {
            assert.equal(key, request);
            calls.push("put");
            assert.deepEqual(await response.json(), { schema: 1 });
          },
        }),
      },
      fetch: async (key, options) => {
        assert.equal(key, request);
        assert.equal(options.cache, "no-cache");
        calls.push("fetch");
        if (!fresh) throw new TypeError("通信に失敗");
        return fresh;
      },
    });
    let response;
    handlers.get("fetch")({
      request,
      respondWith: promise => { response = promise; },
    });
    assert.equal(await response, status === 200 ? fresh : cached);
    assert.deepEqual(calls, ["fetch", status === 200 ? "put" : "match"]);
  });
}

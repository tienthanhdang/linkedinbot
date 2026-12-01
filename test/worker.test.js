import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { runJob } from "../src/index.js";
import { toLittleText } from "../src/lib.js";

class MemKV {
  m = new Map();
  async get(k, type) { const v = this.m.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix }) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
}

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url).includes("anthropic.com")) {
    return Response.json({ content: [{ type: "text", text: "🚀 Bài mẫu (test) #SAP #SAPIBP" }] });
  }
  if (String(url).includes("/rest/posts")) {
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:123" } });
  }
  throw new Error("unexpected fetch " + url);
};

const makeEnv = () => ({ BOT: new MemKV(), ANTHROPIC_API_KEY: "k", ADMIN_PASSWORD: "pw", MIN_PENDING_DRAFTS: "2" });
const auth = { Authorization: "Basic " + btoa("admin:pw") };

test("little text escapes and hashtags", () => {
  assert.equal(toLittleText("A (b) @c #SAP_IBP #Chuỗi"), "A \\(b\\) \\@c {hashtag|\\#|SAP_IBP} {hashtag|\\#|Chuỗi}");
});

test("cron generates drafts, does not publish unapproved", async () => {
  const env = makeEnv();
  const r = await runJob(env);
  assert.match(r, /khong co bai da duyet/);
  const posts = [...env.BOT.m.keys()].filter((k) => k.startsWith("post:"));
  assert.equal(posts.length, 3);
});

test("admin requires password", async () => {
  const res = await worker.fetch(new Request("https://x.dev/"), makeEnv());
  assert.equal(res.status, 401);
});

test("approve -> cron publishes via LinkedIn API", async () => {
  const env = makeEnv();
  await runJob(env);
  await env.BOT.put("token", JSON.stringify({ access_token: "t", person_urn: "urn:li:person:abc", name: "Tien", expires_at: "2099-01-01" }));
  const id = [...env.BOT.m.keys()].find((k) => k.startsWith("post:")).slice(5);
  const res = await worker.fetch(new Request(`https://x.dev/post/${id}/approve`, { method: "POST", headers: auth }), env);
  assert.equal(res.status, 303);
  calls.length = 0;
  const r = await runJob(env);
  assert.match(r, /dang: https:\/\/www.linkedin.com\/feed\/update\/urn:li:share:123/);
  const li = calls.find((c) => c.url.includes("/rest/posts"));
  const body = JSON.parse(li.init.body);
  assert.equal(body.author, "urn:li:person:abc");
  assert.match(body.commentary, /\{hashtag\|\\#\|SAP\}/);
  assert.equal(li.init.headers["X-Restli-Protocol-Version"], "2.0.0");
  const html = await (await worker.fetch(new Request("https://x.dev/", { headers: auth }), env)).text();
  assert.match(html, /Đã đăng \(1\)/);
  assert.match(html, /Tien/);
});

test("oauth callback rejects bad state", async () => {
  const res = await worker.fetch(new Request("https://x.dev/auth/callback?code=a&state=bad"), makeEnv());
  assert.equal(res.status, 400);
});

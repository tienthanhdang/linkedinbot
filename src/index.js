// LinkedIn Bot - Cloudflare Worker
// - Cron Trigger: soan bai (Claude) + dang 1 bai da duyet len LinkedIn (API chinh thuc)
// - Trang quan tri (bao ve bang ADMIN_PASSWORD): xem/sua/duyet/dang bai, dang nhap LinkedIn
import { esc, pickTopic, postBody, systemPrompt } from "./lib.js";
import { TOPICS } from "./topics.js";

const SCOPES = "openid profile w_member_social";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      // LinkedIn goi ve day sau khi dang nhap - kiem tra bang state luu trong KV
      if (url.pathname === "/auth/callback") return await authCallback(url, env);
      if (!checkAdmin(req, env)) {
        return new Response("Can dang nhap", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="linkedin-bot"' } });
      }
      if (req.method === "GET" && url.pathname === "/") return html(await dashboard(env, url.searchParams.get("msg")));
      if (req.method === "GET" && url.pathname === "/auth/login") return authLogin(url, env);
      if (req.method !== "POST") return new Response("Not found", { status: 404 });

      if (url.pathname === "/generate") {
        const p = await generateDraft(env);
        return back(`Da soan bai: ${p.topic}`);
      }
      if (url.pathname === "/run") {
        const r = await runJob(env);
        return back(r);
      }
      const m = url.pathname.match(/^\/post\/([\w-]+)\/(save|approve|unapprove|delete|publish)$/);
      if (m) return back(await postAction(env, m[1], m[2], req));
      return new Response("Not found", { status: 404 });
    } catch (e) {
      await log(env, `LOI: ${e.message}`);
      return back(`LOI: ${e.message}`);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runJob(env).catch((e) => log(env, `LOI cron: ${e.message}`)));
  },
};

// ------------------------------------------------------------- jobs ----
export async function runJob(env) {
  const posts = await listPosts(env);
  const pending = posts.filter((p) => p.status === "draft" || p.status === "approved").length;
  const minPending = Number(env.MIN_PENDING_DRAFTS || 2);
  const msgs = [];
  for (let i = pending; i < minPending + 1; i++) {
    const p = await generateDraft(env);
    msgs.push(`soan: ${p.topic}`);
  }
  const next = (await listPosts(env)).filter((p) => p.status === "approved").sort((a, b) => a.created.localeCompare(b.created))[0];
  if (next) {
    const link = await publishPost(env, next);
    msgs.push(`dang: ${link}`);
  } else {
    msgs.push("khong co bai da duyet de dang");
  }
  const summary = msgs.join(" | ");
  await log(env, `Cron: ${summary}`);
  return summary;
}

async function generateDraft(env) {
  const posts = await listPosts(env);
  const used = new Set(posts.filter((p) => p.status === "posted").map((p) => p.topic));
  const topic = pickTopic(TOPICS, used);
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      max_tokens: 1500,
      system: systemPrompt(env.CTA_LINK || "https://lnkd.in/gzUnhzr5"),
      messages: [{ role: "user", content: `Write a post about: ${topic}` }],
    }),
  });
  if (!r.ok) throw new Error(`Anthropic API ${r.status}: ${await r.text()}`);
  const data = await r.json();
  const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  const post = {
    id: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
    topic,
    text,
    status: env.AUTO_PUBLISH === "true" ? "approved" : "draft",
    created: new Date().toISOString(),
  };
  await savePost(env, post);
  await log(env, `Soan bai: ${topic}`);
  return post;
}

async function publishPost(env, post) {
  const tok = await getToken(env);
  const r = await fetch("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tok.access_token}`,
      "LinkedIn-Version": env.LINKEDIN_API_VERSION || "202611",
      "X-Restli-Protocol-Version": "2.0.0",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(postBody(tok.person_urn, post.text)),
  });
  if (!r.ok) throw new Error(`LinkedIn API ${r.status}: ${await r.text()}`);
  const urn = r.headers.get("x-restli-id") || "";
  post.status = "posted";
  post.postedAt = new Date().toISOString();
  post.url = urn ? `https://www.linkedin.com/feed/update/${urn}/` : "";
  await savePost(env, post);
  await log(env, `DA DANG: ${post.topic} ${post.url}`);
  return post.url || "(khong co link)";
}

async function postAction(env, id, action, req) {
  const post = await env.BOT.get(`post:${id}`, "json");
  if (!post) return "Khong tim thay bai";
  if (action === "delete") {
    await env.BOT.delete(`post:${id}`);
    return "Da xoa bai";
  }
  if (post.status === "posted") return "Bai da dang, khong sua duoc";
  if (action === "save") {
    post.text = String((await req.formData()).get("text") || "").trim();
    await savePost(env, post);
    return "Da luu";
  }
  if (action === "approve") post.status = "approved";
  if (action === "unapprove") post.status = "draft";
  if (action === "publish") return `Da dang: ${await publishPost(env, post)}`;
  await savePost(env, post);
  return action === "approve" ? "Da duyet - se dang o lan chay toi" : "Da chuyen ve nhap";
}

// ------------------------------------------------------------ OAuth ----
function authLogin(url, env) {
  const state = crypto.randomUUID();
  // luu state 10 phut
  const p = env.BOT.put(`oauth_state:${state}`, "1", { expirationTtl: 600 });
  const target = "https://www.linkedin.com/oauth/v2/authorization?" + new URLSearchParams({
    response_type: "code",
    client_id: env.LINKEDIN_CLIENT_ID,
    redirect_uri: `${url.origin}/auth/callback`,
    state,
    scope: SCOPES,
  });
  return p.then(() => Response.redirect(target, 302));
}

async function authCallback(url, env) {
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !code || !(await env.BOT.get(`oauth_state:${state}`))) {
    return new Response(`Dang nhap that bai: ${url.searchParams.get("error_description") || "state khong hop le"}`, { status: 400 });
  }
  await env.BOT.delete(`oauth_state:${state}`);
  const r = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${url.origin}/auth/callback`,
      client_id: env.LINKEDIN_CLIENT_ID,
      client_secret: env.LINKEDIN_CLIENT_SECRET,
    }),
  });
  if (!r.ok) return new Response(`Lay token that bai: ${await r.text()}`, { status: 400 });
  const tok = await r.json();
  const me = await (await fetch("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
  const saved = {
    access_token: tok.access_token,
    expires_at: new Date(Date.now() + tok.expires_in * 1000).toISOString(),
    person_urn: `urn:li:person:${me.sub}`,
    name: me.name,
  };
  await env.BOT.put("token", JSON.stringify(saved));
  await log(env, `Dang nhap LinkedIn: ${saved.name}, het han ${saved.expires_at.slice(0, 10)}`);
  return Response.redirect(`${url.origin}/?msg=${encodeURIComponent("Dang nhap LinkedIn thanh cong")}`, 302);
}

async function getToken(env) {
  const tok = await env.BOT.get("token", "json");
  if (!tok) throw new Error("Chua dang nhap LinkedIn - mo trang quan tri, bam 'Dang nhap LinkedIn'");
  if (new Date(tok.expires_at) < new Date()) throw new Error("Token LinkedIn het han (60 ngay) - dang nhap lai");
  return tok;
}

// ----------------------------------------------------------- storage ----
async function listPosts(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.BOT.list({ prefix: "post:", cursor });
    for (const k of page.keys) {
      const p = await env.BOT.get(k.name, "json");
      if (p) out.push(p);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

const savePost = (env, p) => env.BOT.put(`post:${p.id}`, JSON.stringify(p));

async function log(env, msg) {
  const lines = (await env.BOT.get("log", "json")) || [];
  lines.unshift(`[${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC] ${msg}`);
  await env.BOT.put("log", JSON.stringify(lines.slice(0, 50)));
  console.log(msg);
}

// ------------------------------------------------------------- admin ----
function checkAdmin(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const h = req.headers.get("Authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  const pass = atob(h.slice(6)).split(":").slice(1).join(":");
  if (pass.length !== env.ADMIN_PASSWORD.length) return false;
  let diff = 0;
  for (let i = 0; i < pass.length; i++) diff |= pass.charCodeAt(i) ^ env.ADMIN_PASSWORD.charCodeAt(i);
  return diff === 0;
}

const back = (msg) => new Response(null, { status: 303, headers: { Location: `/?msg=${encodeURIComponent(msg)}` } });
const html = (body) => new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });

async function dashboard(env, msg) {
  const posts = (await listPosts(env)).sort((a, b) => b.created.localeCompare(a.created));
  const tok = await env.BOT.get("token", "json");
  const logs = (await env.BOT.get("log", "json")) || [];
  const group = (s) => posts.filter((p) => p.status === s);
  const btn = (id, action, label, cls = "") =>
    `<form method="post" action="/post/${esc(id)}/${action}" style="display:inline"><button class="${cls}">${label}</button></form>`;
  const card = (p) => `
    <div class="card">
      <div class="meta"><b>${esc(p.topic)}</b> · ${esc(p.created.slice(0, 10))}${p.url ? ` · <a href="${esc(p.url)}" target="_blank">xem trên LinkedIn</a>` : ""}</div>
      ${p.status === "posted"
        ? `<pre>${esc(p.text)}</pre>`
        : `<form method="post" action="/post/${esc(p.id)}/save"><textarea name="text">${esc(p.text)}</textarea><button>Lưu</button></form>
           ${p.status === "draft" ? btn(p.id, "approve", "✅ Duyệt", "ok") : btn(p.id, "unapprove", "↩ Bỏ duyệt")}
           ${btn(p.id, "publish", "🚀 Đăng ngay", "go")}`}
      ${btn(p.id, "delete", "Xoá", "del")}
    </div>`;
  const section = (title, list) => `<h2>${title} (${list.length})</h2>${list.map(card).join("") || "<p class=muted>Trống</p>"}`;

  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LinkedIn Bot</title><style>
body{font-family:system-ui,sans-serif;max-width:860px;margin:0 auto;padding:16px;background:#f4f2ee;color:#1d1d1d}
h1{margin:0 0 4px}h2{margin-top:28px;border-bottom:2px solid #0a66c2;padding-bottom:4px}
.card{background:#fff;border-radius:10px;padding:14px;margin:10px 0;box-shadow:0 1px 3px #0002}
.meta{font-size:14px;margin-bottom:8px}textarea{width:100%;min-height:260px;font:14px/1.45 system-ui;box-sizing:border-box;padding:8px}
pre{white-space:pre-wrap;font:14px/1.45 system-ui;margin:0}
button{margin:6px 6px 0 0;padding:6px 12px;border:1px solid #ccc;border-radius:16px;background:#fff;cursor:pointer}
.ok{background:#057642;color:#fff;border:0}.go{background:#0a66c2;color:#fff;border:0}.del{color:#b00}
.bar{background:#fff;border-radius:10px;padding:12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.msg{background:#fff3c4;padding:10px;border-radius:8px;margin:10px 0}.muted{color:#777}
details{background:#fff;border-radius:10px;padding:10px;margin-top:20px;font-size:13px}
</style></head><body>
<h1>LinkedIn Bot</h1>
<p class="muted">Lịch tự động: Thứ 2/4/6 lúc 08:45 (giờ VN) · AUTO_PUBLISH = ${esc(env.AUTO_PUBLISH || "false")}</p>
${msg ? `<div class="msg">${esc(msg)}</div>` : ""}
<div class="bar">
  ${tok ? `👤 <b>${esc(tok.name)}</b> · token hết hạn ${esc(tok.expires_at.slice(0, 10))}` : "⚠️ Chưa đăng nhập LinkedIn"}
  <a href="/auth/login"><button>${tok ? "Đăng nhập lại" : "Đăng nhập LinkedIn"}</button></a>
  <form method="post" action="/generate"><button>✍️ Soạn thêm 1 bài</button></form>
  <form method="post" action="/run"><button>▶ Chạy lịch ngay</button></form>
</div>
${section("Chờ duyệt", group("draft"))}
${section("Đã duyệt – sẽ đăng lần chạy tới", group("approved"))}
${section("Đã đăng", group("posted"))}
<details><summary>Nhật ký</summary><pre>${esc(logs.join("\n"))}</pre></details>
</body></html>`;
}

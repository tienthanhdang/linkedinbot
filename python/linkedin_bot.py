#!/usr/bin/env python3
"""
LinkedIn automation - dung API chinh thuc cua LinkedIn (khong qua Taplio).

Quy trinh:
    generate  -> Claude soan bai song ngu Viet/Anh, luu vao queue/drafts/
    (anh duyet: chuyen file .md sang queue/approved/  - hoac AUTO_PUBLISH=true)
    publish   -> dang 1 bai trong queue/approved/ len LinkedIn, chuyen sang queue/posted/
    run       -> generate (neu so bai cho duyet thap) + publish  (lenh cho Task Scheduler)

Lenh:
    python linkedin_bot.py auth                 # dang nhap LinkedIn 1 lan (token song 60 ngay)
    python linkedin_bot.py generate [-n 3]      # soan bai
    python linkedin_bot.py publish [--dry-run]  # dang bai ke tiep
    python linkedin_bot.py run [--dry-run]      # chay theo lich
    python linkedin_bot.py status               # xem hang doi + han token
"""
from __future__ import annotations

import argparse
import datetime as dt
import http.server
import json
import os
import random
import re
import secrets
import sys
import threading
import urllib.parse
import webbrowser
from pathlib import Path

import requests
from dotenv import load_dotenv

BASE = Path(__file__).resolve().parent
load_dotenv(BASE / ".env")

QUEUE = BASE / "queue"
DRAFTS, APPROVED, POSTED = QUEUE / "drafts", QUEUE / "approved", QUEUE / "posted"
TOKEN_FILE = BASE / "token.json"
TOPICS_FILE = BASE / "topics.txt"
LOG_FILE = BASE / "bot.log"

CLIENT_ID = os.getenv("LINKEDIN_CLIENT_ID", "")
CLIENT_SECRET = os.getenv("LINKEDIN_CLIENT_SECRET", "")
REDIRECT_URI = os.getenv("LINKEDIN_REDIRECT_URI", "http://localhost:8765/callback")
LI_VERSION = os.getenv("LINKEDIN_API_VERSION", "202611")
ANTHROPIC_MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
AUTO_PUBLISH = os.getenv("AUTO_PUBLISH", "false").lower() == "true"
MIN_PENDING = int(os.getenv("MIN_PENDING_DRAFTS", "2"))
CTA_LINK = os.getenv("CTA_LINK", "https://lnkd.in/gzUnhzr5")
SCOPES = "openid profile w_member_social"

for d in (DRAFTS, APPROVED, POSTED):
    d.mkdir(parents=True, exist_ok=True)


def log(msg: str) -> None:
    line = f"[{dt.datetime.now():%Y-%m-%d %H:%M:%S}] {msg}"
    print(line)
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(line + "\n")


# ---------------------------------------------------------------- OAuth ----
def cmd_auth(_args) -> None:
    if not CLIENT_ID or not CLIENT_SECRET:
        sys.exit("Thieu LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET trong file .env")
    state = secrets.token_urlsafe(16)
    url = "https://www.linkedin.com/oauth/v2/authorization?" + urllib.parse.urlencode({
        "response_type": "code", "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT_URI, "state": state, "scope": SCOPES,
    })
    result: dict = {}
    parsed = urllib.parse.urlparse(REDIRECT_URI)

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            result.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write("Xong! Quay lai cua so lenh.".encode())
            threading.Thread(target=self.server.shutdown, daemon=True).start()

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer((parsed.hostname, parsed.port), Handler)
    print("Mo trinh duyet de dang nhap LinkedIn...\n" + url)
    webbrowser.open(url)
    srv.serve_forever()

    if result.get("state") != state or "code" not in result:
        sys.exit(f"Dang nhap that bai: {result}")
    r = requests.post("https://www.linkedin.com/oauth/v2/accessToken", data={
        "grant_type": "authorization_code", "code": result["code"],
        "redirect_uri": REDIRECT_URI, "client_id": CLIENT_ID,
        "client_secret": CLIENT_SECRET,
    }, timeout=30)
    r.raise_for_status()
    tok = r.json()
    me = requests.get("https://api.linkedin.com/v2/userinfo",
                      headers={"Authorization": f"Bearer {tok['access_token']}"},
                      timeout=30).json()
    tok["person_urn"] = f"urn:li:person:{me['sub']}"
    tok["name"] = me.get("name")
    tok["expires_at"] = (dt.datetime.now() + dt.timedelta(seconds=tok["expires_in"])).isoformat()
    TOKEN_FILE.write_text(json.dumps(tok, indent=2), encoding="utf-8")
    log(f"Dang nhap OK: {tok['name']} ({tok['person_urn']}), token het han {tok['expires_at'][:10]}")


def load_token() -> dict:
    if not TOKEN_FILE.exists():
        sys.exit("Chua dang nhap. Chay: python linkedin_bot.py auth")
    tok = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
    if dt.datetime.fromisoformat(tok["expires_at"]) < dt.datetime.now():
        sys.exit("Token LinkedIn da het han (60 ngay). Chay lai: python linkedin_bot.py auth")
    return tok


# ------------------------------------------------------------- Generate ----
SYSTEM_PROMPT = f"""You ghost-write LinkedIn posts for Tien Dang Thanh, a B2B sales & business
development manager at TeamWork Vietnam (SAP partner) specializing in SAP IBP, S/4HANA, SCM, eWM,
AWS/Azure for supply chain. Audience: supply-chain/logistics leaders and IT decision-makers in Vietnam.

Format (match his existing posts exactly):
- Vietnamese version first: emoji headline, 1-2 sentence hook, 3-5 bullet points starting with ✅,
  one question or call to action, then the link {CTA_LINK}
- A separator line: ===========================
- English version of the same content, same structure
- Final line: 5-8 hashtags (e.g. #SAP #SAPIBP #SupplyChain #DigitalTransformation #TeamWork)
- Under 1,800 characters total. Practical, concrete, no hype, no invented statistics or customer names.
- If you mention SAP release facts, keep them general unless certain.
Output ONLY the post text, nothing else."""


def pick_topics(n: int) -> list[str]:
    topics = [t.strip() for t in TOPICS_FILE.read_text(encoding="utf-8").splitlines()
              if t.strip() and not t.startswith("#")]
    used = set()
    for f in POSTED.glob("*.md"):
        m = re.search(r"^topic: (.+)$", f.read_text(encoding="utf-8"), re.M)
        if m:
            used.add(m.group(1).strip())
    fresh = [t for t in topics if t not in used] or topics
    random.shuffle(fresh)
    return fresh[:n]


def generate_post(topic: str) -> str:
    import anthropic
    client = anthropic.Anthropic()  # doc ANTHROPIC_API_KEY tu .env
    msg = client.messages.create(
        model=ANTHROPIC_MODEL, max_tokens=1500, system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": f"Write a post about: {topic}"}],
    )
    return "".join(b.text for b in msg.content if b.type == "text").strip()


def save_post(text: str, topic: str, folder: Path) -> Path:
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    slug = re.sub(r"[^a-z0-9]+", "-", topic.lower())[:40].strip("-")
    path = folder / f"{stamp}-{slug}.md"
    path.write_text(f"---\ntopic: {topic}\n---\n{text}\n", encoding="utf-8")
    return path


def cmd_generate(args) -> None:
    target = APPROVED if AUTO_PUBLISH else DRAFTS
    for topic in pick_topics(args.n):
        p = save_post(generate_post(topic), topic, target)
        log(f"Da soan: {p.relative_to(BASE)}")
    if not AUTO_PUBLISH:
        log(f"-> Doc bai trong {DRAFTS.relative_to(BASE)}, sua neu can, "
            f"roi chuyen file sang {APPROVED.relative_to(BASE)} de duoc dang.")


# -------------------------------------------------------------- Publish ----
RESERVED = r"\|{}@[]()<>*_~"


def to_little_text(text: str) -> str:
    """LinkedIn 'commentary' dung little-text format: phai escape ky tu dac biet,
    hashtag viet dang {hashtag|\\#|Tag}."""
    out, i = [], 0
    for m in re.finditer(r"#(\w+)", text):
        out.append(_escape(text[i:m.start()]))
        out.append("{hashtag|\\#|" + m.group(1) + "}")
        i = m.end()
    out.append(_escape(text[i:]))
    return "".join(out)


def _escape(s: str) -> str:
    return "".join("\\" + c if c in RESERVED or c == "#" else c for c in s)


def read_post(path: Path) -> str:
    raw = path.read_text(encoding="utf-8")
    return re.sub(r"^---\n.*?\n---\n", "", raw, flags=re.S).strip()


def publish(text: str, tok: dict, dry_run: bool = False) -> str:
    body = {
        "author": tok["person_urn"],
        "commentary": to_little_text(text),
        "visibility": "PUBLIC",
        "distribution": {"feedDistribution": "MAIN_FEED", "targetEntities": [],
                         "thirdPartyDistributionChannels": []},
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": False,
    }
    if dry_run:
        print(json.dumps(body, ensure_ascii=False, indent=2))
        return "DRY-RUN"
    r = requests.post("https://api.linkedin.com/rest/posts", json=body, timeout=30, headers={
        "Authorization": f"Bearer {tok['access_token']}",
        "LinkedIn-Version": LI_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
        "Content-Type": "application/json",
    })
    if r.status_code >= 300:
        raise RuntimeError(f"LinkedIn API {r.status_code}: {r.text}")
    return r.headers.get("x-restli-id", "?")


def cmd_publish(args) -> None:
    items = sorted(APPROVED.glob("*.md"))
    if not items:
        log("Khong co bai nao trong queue/approved - bo qua.")
        return
    path = items[0]
    tok = {"person_urn": "urn:li:person:DRYRUN"} if args.dry_run else load_token()
    post_id = publish(read_post(path), tok, args.dry_run)
    if args.dry_run:
        log(f"[dry-run] se dang: {path.name}")
        return
    path.rename(POSTED / path.name)
    log(f"DA DANG: {path.name} -> https://www.linkedin.com/feed/update/{post_id}/")


def cmd_run(args) -> None:
    pending = len(list(DRAFTS.glob("*.md"))) + len(list(APPROVED.glob("*.md")))
    if pending < MIN_PENDING:
        args.n = MIN_PENDING + 1 - pending
        cmd_generate(args)
    cmd_publish(args)


def cmd_status(_args) -> None:
    print(f"Cho duyet : {len(list(DRAFTS.glob('*.md')))}  ({DRAFTS})")
    print(f"Da duyet  : {len(list(APPROVED.glob('*.md')))}  ({APPROVED})")
    print(f"Da dang   : {len(list(POSTED.glob('*.md')))}")
    print(f"AUTO_PUBLISH = {AUTO_PUBLISH}")
    if TOKEN_FILE.exists():
        tok = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
        print(f"Tai khoan : {tok.get('name')}  - token het han {tok['expires_at'][:10]}")
    else:
        print("Tai khoan : chua dang nhap (python linkedin_bot.py auth)")


def main() -> None:
    p = argparse.ArgumentParser(description="LinkedIn automation (API chinh thuc)")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("auth").set_defaults(fn=cmd_auth)
    g = sub.add_parser("generate"); g.add_argument("-n", type=int, default=3); g.set_defaults(fn=cmd_generate)
    for name, fn in (("publish", cmd_publish), ("run", cmd_run)):
        s = sub.add_parser(name); s.add_argument("--dry-run", action="store_true"); s.set_defaults(fn=fn, n=3)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    args = p.parse_args()
    try:
        args.fn(args)
    except Exception as e:  # ghi log de xem lai khi chay theo lich
        log(f"LOI: {e}")
        raise


if __name__ == "__main__":
    main()

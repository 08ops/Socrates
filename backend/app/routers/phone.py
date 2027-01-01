"""Phone access: turned on and paired from Settings on the computer; phones pair at /pair (see services/phone.py)."""
from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from pydantic import BaseModel, Field

from .. import config
from ..services import phone, phone_cert

router = APIRouter(tags=["phone"])


class PhoneIn(BaseModel):
    enabled: bool


@router.get("/api/phone")
def phone_status() -> dict:
    return phone.status()


@router.put("/api/phone")
def set_phone(body: PhoneIn) -> dict:
    config.save_settings(phone_access=body.enabled)
    if body.enabled:
        phone.start()
    else:
        phone.stop()
    return phone.status()


@router.post("/api/phone/code")
def new_code() -> dict:
    phone.new_code()
    return phone.status()


@router.delete("/api/phone/devices/{device_id}")
def forget_device(device_id: str) -> dict:
    phone.forget(device_id)
    return phone.status()


@router.get("/phone/certificate")
def certificate() -> Response:
    """The computer's certificate authority, as a profile an iPhone installs: then its secure address works."""
    headers = {"Content-Disposition": 'attachment; filename="Socrates.mobileconfig"', "Cache-Control": "no-store"}
    return Response(phone_cert.profile(), media_type="application/x-apple-aspen-config", headers=headers)


class PairIn(BaseModel):
    code: str = Field(..., max_length=12)


def _device_name(user_agent: str) -> str:
    """"Pixel 7" from an Android browser's User-Agent; else the kind of phone."""
    if m := re.search(r"Android [\d.]+; (?:[a-z]{2}[-_][a-zA-Z]{2}; )?([^;)]+?)(?: Build/[^;)]*)?[;)]", user_agent):
        name = m.group(1).strip()
        if name and name != "K":  # newer Chrome hides the model as "K"
            return name
    for kind in ("iPhone", "iPad", "Android"):
        if kind in user_agent:
            return kind if kind != "Android" else "Android phone"
    return "Phone"


@router.post("/api/phone/pair")
def pair(body: PairIn, request: Request, response: Response) -> dict:
    token = phone.pair(body.code, _device_name(request.headers.get("user-agent", "")))
    if not token:
        raise HTTPException(403, "That isn't the code on the computer.")
    response.set_cookie(phone.COOKIE, token, max_age=5 * 365 * 24 * 3600, httponly=True, samesite="lax")
    return {"ok": True}


PAIR_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f5f1e8">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Socrates">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<title>Socrates</title>
<style>
  :root { --paper: #f5f1e8; --surface: #fbf9f4; --ink: #1f1b16; --muted: #6f675c; --line: #e2dccf; --accent: #2f4b7c; --ribbon: #b3261e; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: var(--paper); color: var(--ink); font: 16px/1.45 system-ui, sans-serif; display: flex; justify-content: center; }
  main { width: 100%; max-width: 420px; padding: 56px 24px 32px; }
  img { width: 56px; height: 56px; }
  h1 { font: 400 2.2rem/1.1 Georgia, 'Times New Roman', serif; margin: 20px 0 28px; }
  label { display: block; margin-bottom: 6px; color: var(--muted); font-size: 0.85rem; font-weight: 600; }
  input { width: 100%; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--ink);
          font: 600 1.6rem/1 ui-monospace, monospace; letter-spacing: 0.35em; text-align: center; }
  button { width: 100%; margin-top: 14px; padding: 13px; border: 0; border-radius: 10px; background: var(--accent); color: #fff; font: 600 1rem system-ui, sans-serif; }
  button:disabled { opacity: 0.6; }
  p { color: var(--ribbon); font-size: 0.9rem; min-height: 1.3em; }
</style>
</head>
<body>
<main>
  <img src="/icon-192.png" alt="">
  <h1>Socrates</h1>
  <form id="f">
    <label for="code">Pairing code</label>
    <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" autofocus>
    <button id="go">Pair</button>
    <p id="err"></p>
  </form>
</main>
<script>
  const f = document.getElementById('f'), code = document.getElementById('code'), go = document.getElementById('go'), err = document.getElementById('err')
  const send = async () => {
    go.disabled = true
    err.textContent = ''
    try {
      const r = await fetch('/api/phone/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.value }) })
      if (r.ok) return location.replace('/')
      err.textContent = (await r.json()).detail || 'Wrong code'
    } catch (x) { err.textContent = String(x) }
    go.disabled = false
    code.select()
  }
  f.onsubmit = (e) => {
    e.preventDefault()
    send()
  }
  // The QR in Connect a phone on the computer opens /pair?code=...: pair at once, and keep the code out of the history.
  const given = new URLSearchParams(location.search).get('code')
  if (given) {
    history.replaceState(null, '', '/pair')
    code.value = given
    send()
  }
</script>
</body>
</html>
"""


@router.get("/pair", response_class=HTMLResponse)
def pair_page(request: Request):
    # A phone already paired (Socrates kept on its home screen from this page, say) goes on to the library.
    if phone.allowed(request.cookies.get(phone.COOKIE)):
        return RedirectResponse("/", 303)
    return PAIR_PAGE

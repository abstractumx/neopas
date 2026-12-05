"""Shared helpers for the agency tools: env, guardrails, HTTP, audit log.

Standard library only (plus PyYAML for the guardrails file).
"""
import datetime
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_PATH = os.path.join(ROOT, "logs", "actions.jsonl")


def load_env():
    """Read ROOT/.env into os.environ (existing variables win)."""
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def require_env(name):
    load_env()
    value = os.environ.get(name, "")
    if not value:
        die(f"{name} is not set. Add it to {os.path.join(ROOT, '.env')} (see .env.example).")
    return value


def guardrails():
    with open(os.path.join(ROOT, "config", "guardrails.yml")) as fh:
        return yaml.safe_load(fh)


def die(message, code=1):
    print(f"ERROR: {message}", file=sys.stderr)
    sys.exit(code)


def out(data):
    print(json.dumps(data, indent=2, ensure_ascii=False, default=str))


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def log_action(system, action, detail):
    """Append one line per write to an external system. Never log secrets."""
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    with open(LOG_PATH, "a") as fh:
        fh.write(json.dumps({"ts": now_iso(), "system": system, "action": action, "detail": detail},
                            ensure_ascii=False, default=str) + "\n")


def read_log():
    if not os.path.exists(LOG_PATH):
        return []
    with open(LOG_PATH) as fh:
        return [json.loads(line) for line in fh if line.strip()]


class ApiError(Exception):
    def __init__(self, status, body):
        super().__init__(f"HTTP {status}: {body}")
        self.status = status
        self.body = body


def http(method, url, headers=None, json_body=None, form=None, params=None):
    """Make one HTTP call. Returns parsed JSON (or None for an empty body). Raises ApiError."""
    if params:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(params, doseq=True)
    headers = dict(headers or {})
    data = None
    if json_body is not None:
        data = json.dumps(json_body).encode()
        headers["Content-Type"] = "application/json"
    elif form is not None:
        data = urllib.parse.urlencode(form, doseq=True).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    headers.setdefault("User-Agent", "agency-tools/1.0")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read().decode()
    except urllib.error.HTTPError as err:
        raise ApiError(err.code, err.read().decode(errors="replace")) from None
    except urllib.error.URLError as err:
        raise ApiError(0, f"network error: {err.reason}") from None
    return json.loads(raw) if raw.strip() else None


def parse_kv(pairs):
    """['a=1', 'b=x'] -> {'a': '1', 'b': 'x'}"""
    result = {}
    for pair in pairs or []:
        if "=" not in pair:
            die(f"expected key=value, got '{pair}'")
        key, value = pair.split("=", 1)
        result[key] = value
    return result

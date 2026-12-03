"""Real Chrome acceptance for the NetForge Classroom Private Chat UI."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from hashlib import sha256
from pathlib import Path
from typing import Any, Self
from uuid import uuid4

from netforge.protocol import Error, Hello, decode_control, encode_control
from test_f09_frontend_browser import Browser, http_json
from websockets.asyncio.client import connect

FRONTEND = "http://127.0.0.1:5173"
SERVER = "http://127.0.0.1:8000"
DEBUG = "http://127.0.0.1:9222"
CODE = "netforge-classroom-test"
ADMIN = "netforge-classroom-admin"
EVIDENCE = Path(os.environ["NETFORGE_CLASSROOM_EVIDENCE"])
_SENSITIVE_FIELD_RE = re.compile(
    r'("?(?:admission_ticket|admin_token|x-netforge-admin-token|code)"?\s*[:=]\s*)'
    r'("[^"]*"|\S+)',
    re.IGNORECASE,
)


def _redact(text: str) -> str:
    redacted = text
    for secret in (CODE, ADMIN):
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    return _SENSITIVE_FIELD_RE.sub(r"\1[REDACTED]", redacted)


def _redact_url(raw_url: str) -> str:
    if not raw_url:
        return ""
    parsed = urllib.parse.urlsplit(raw_url)
    base = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
    return _redact(base)


def _safe_slug(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return cleaned or "unknown"


class DiagnosticBrowser(Browser):
    """Browser client that records redacted CDP errors and admission HTTP status."""

    def __init__(self, websocket_url: str) -> None:
        super().__init__(websocket_url)
        self.js_errors: list[dict[str, Any]] = []
        self.http_events: list[dict[str, Any]] = []
        self.network_failures: list[dict[str, Any]] = []
        self._request_paths: dict[str, str] = {}

    async def __aenter__(self) -> Self:
        await super().__aenter__()
        await self.call("Log.enable")
        await self.call("Network.enable")
        return self

    def _record_event(self, payload: dict[str, Any]) -> None:
        method = payload.get("method")
        params = payload.get("params") or {}
        if method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails") or {}
            exc = details.get("exception") or {}
            self.js_errors.append(
                {
                    "source": "Runtime.exceptionThrown",
                    "text": _redact(str(details.get("text", ""))),
                    "description": _redact(str(exc.get("description", ""))),
                    "url": _redact_url(str(details.get("url", ""))),
                }
            )
            self.js_errors = self.js_errors[-30:]
        elif method == "Log.entryAdded":
            entry = params.get("entry") or {}
            level = str(entry.get("level", ""))
            source = str(entry.get("source", ""))
            if level == "error" or source in {"javascript", "network", "security"}:
                self.js_errors.append(
                    {
                        "source": f"Log.{source}",
                        "level": level,
                        "text": _redact(str(entry.get("text", ""))),
                        "url": _redact_url(str(entry.get("url", ""))),
                    }
                )
                self.js_errors = self.js_errors[-30:]
        elif method == "Network.requestWillBeSent":
            request_id = str(params.get("requestId", ""))
            req = params.get("request") or {}
            url = str(req.get("url", ""))
            if request_id and url:
                self._request_paths[request_id] = urllib.parse.urlsplit(url).path
                if len(self._request_paths) > 200:
                    oldest = next(iter(self._request_paths))
                    self._request_paths.pop(oldest, None)
        elif method == "Network.responseReceived":
            request_id = str(params.get("requestId", ""))
            resp = params.get("response") or {}
            url = str(resp.get("url", ""))
            path = urllib.parse.urlsplit(url).path or self._request_paths.get(request_id, "")
            status = int(resp.get("status", 0) or 0)
            if (
                "/classroom" in path
                or "/admit" in path
                or "/nodes" in path
                or status >= 400
            ):
                self.http_events.append(
                    {
                        "path": _redact(path),
                        "status": status,
                        "statusText": _redact(str(resp.get("statusText", ""))),
                        "resourceType": str(params.get("type", "")),
                    }
                )
                self.http_events = self.http_events[-40:]
            self._request_paths.pop(request_id, None)
        elif method == "Network.loadingFailed":
            request_id = str(params.get("requestId", ""))
            path = self._request_paths.pop(request_id, "")
            self.network_failures.append(
                {
                    "path": _redact(path),
                    "errorText": _redact(str(params.get("errorText", ""))),
                    "resourceType": str(params.get("type", "")),
                    "canceled": bool(params.get("canceled", False)),
                }
            )
            self.network_failures = self.network_failures[-30:]

    async def call(self, method: str, params: dict | None = None) -> dict[str, Any]:
        assert self.websocket is not None
        self.identifier += 1
        identifier = self.identifier
        await self.websocket.send(
            json.dumps({"id": identifier, "method": method, "params": params or {}})
        )
        while True:
            response = json.loads(await self.websocket.recv())
            if "method" in response and "id" not in response:
                self._record_event(response)
                continue
            if response.get("id") == identifier:
                if "error" in response:
                    raise RuntimeError(response["error"])
                return response.get("result", {})

    async def screenshot(self, name: str) -> None:
        result = await self.call(
            "Page.captureScreenshot",
            {"format": "png", "captureBeyondViewport": True},
        )
        EVIDENCE.mkdir(parents=True, exist_ok=True)
        (EVIDENCE / name).write_bytes(base64.b64decode(result["data"]))


async def evaluate(browser: Browser, expression: str):
    result = await browser.call(
        "Runtime.evaluate",
        {"expression": expression, "returnByValue": True, "awaitPromise": True},
    )
    if result.get("exceptionDetails"):
        raise AssertionError(result["exceptionDetails"])
    return result.get("result", {}).get("value")


async def wait_for(predicate, description: str, timeout: float = 15):
    try:
        async with asyncio.timeout(timeout):
            while True:
                value = predicate()
                if asyncio.iscoroutine(value):
                    value = await value
                if value:
                    return value
                await asyncio.sleep(0.1)
    except TimeoutError as error:
        raise AssertionError(f"timed out waiting for {description}") from error


async def wait_for_join_ready(
    browser: Browser,
    *,
    require_code: bool = True,
    nav_token: str | None = None,
) -> None:
    expr = f"""(() => {{
        const expectedToken = {json.dumps(nav_token)};
        if (expectedToken && window.__netforgePendingNav === expectedToken) {{
            return false;
        }}
        const card = document.querySelector('[data-testid="join-card"]');
        const aliasInput = document.querySelector('[data-testid="join-alias"]');
        const codeInput = document.querySelector('[data-testid="join-code"]');
        const joinButton = document.querySelector('[data-testid="join-network"]');
        if (!card || card.dataset.ready !== 'true') return false;
        if (!aliasInput || !joinButton) return false;
        if ({json.dumps(require_code)} && !codeInput) return false;
        return true;
    }})()"""

    async def is_ready() -> bool:
        try:
            return bool(await evaluate(browser, expr))
        except RuntimeError as error:
            message = str(error)
            if "-32000" in message or "Execution context" in message:
                return False
            raise

    await wait_for(is_ready, "hydrated join form ready")


async def capture_join_diagnostics(
    browser: Browser,
    alias: str,
    stage: str,
    error: BaseException,
) -> dict[str, Path | None]:
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    slug = f"{_safe_slug(alias)}-{_safe_slug(stage)}"
    screenshot_name = f"join-failure-{slug}.png"
    screenshot_path: Path | None = None
    try:
        await browser.screenshot(screenshot_name)
        screenshot_path = EVIDENCE / screenshot_name
    except Exception:  # noqa: BLE001 - best-effort diagnostics
        screenshot_path = None

    dom_state: dict[str, Any] = {}
    try:
        raw_state = await evaluate(
            browser,
            """(() => {
                const card = document.querySelector('[data-testid="join-card"]');
                const aliasEl = document.querySelector('[data-testid="join-alias"]');
                const codeEl = document.querySelector('[data-testid="join-code"]');
                const button = document.querySelector('[data-testid="join-network"]');
                const errorEl = document.querySelector('[data-testid="join-error"]');
                const historyEl = document.querySelector(
                    '[data-testid="classroom-offline-history"]'
                );
                const connEl = document.querySelector(
                    '[data-testid="classroom-connection-state"]'
                );
                const notices = [
                    ...document.querySelectorAll('.notice, [role="alert"], [role="status"]')
                ]
                    .map((el) => el.textContent?.trim() ?? '')
                    .filter(Boolean);
                return {
                    url: window.location.href,
                    documentReadyState: document.readyState,
                    selectors: {
                        joinCard: Boolean(card),
                        joinAlias: Boolean(aliasEl),
                        joinCode: Boolean(codeEl),
                        joinButton: Boolean(button),
                        joinError: Boolean(errorEl),
                        offlineHistory: Boolean(historyEl),
                        connectionState: Boolean(connEl),
                    },
                    inputs: {
                        aliasPopulated: Boolean(aliasEl && aliasEl.value.trim()),
                        codePopulated: Boolean(codeEl && codeEl.value.length > 0),
                    },
                    button: {
                        exists: Boolean(button),
                        disabled: button ? Boolean(button.disabled) : null,
                        text: button ? (button.textContent ?? '').trim() : null,
                    },
                    readiness: {
                        hydrated: card?.dataset.hydrated ?? null,
                        storageReady: card?.dataset.storageReady ?? null,
                        classroomReady: card?.dataset.classroomReady ?? null,
                        ready: card?.dataset.ready ?? null,
                    },
                    connectionState: connEl
                        ? {
                              state: connEl.dataset.state ?? null,
                              text: (connEl.textContent ?? '').trim(),
                          }
                        : {
                              state: 'DISCONNECTED',
                              text: null,
                          },
                    formErrors: errorEl ? [(errorEl.textContent ?? '').trim()] : [],
                    visibleNotices: notices,
                };
            })()""",
        )
        if isinstance(raw_state, dict):
            dom_state = raw_state
    except Exception as dom_error:  # noqa: BLE001 - best-effort diagnostics
        dom_state = {"domInspectionError": _redact(repr(dom_error))}

    if "url" in dom_state:
        dom_state["url"] = _redact_url(str(dom_state["url"]))
    button_info = dom_state.get("button")
    if isinstance(button_info, dict) and button_info.get("text") is not None:
        button_info["text"] = _redact(str(button_info["text"]))
    for key in ("formErrors", "visibleNotices"):
        entries = dom_state.get(key)
        if isinstance(entries, list):
            dom_state[key] = [_redact(str(item)) for item in entries]

    js_errors = list(getattr(browser, "js_errors", []))
    http_events = list(getattr(browser, "http_events", []))
    network_failures = list(getattr(browser, "network_failures", []))
    report = {
        "alias": _redact(alias),
        "stage": stage,
        "error": _redact(repr(error)),
        "screenshot": str(screenshot_path) if screenshot_path else None,
        "dom": dom_state,
        "jsErrors": js_errors,
        "admissionHttpEvents": http_events,
        "networkFailures": network_failures,
    }
    diag_path = EVIDENCE / f"join-diagnostics-{slug}.json"
    diag_path.write_text(json.dumps(report, indent=2, ensure_ascii=False))
    return {"screenshot": screenshot_path, "diagnostics": diag_path}


async def set_input(browser: Browser, selector: str, value: str) -> None:
    await evaluate(
        browser,
        f"""(() => {{
            const selector = {json.dumps(selector)};
            const nextValue = {json.dumps(value)};
            const element = document.querySelector(selector);
            if (!element) throw new Error('missing input: ' + selector);
            const setter = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value'
            ).set;
            setter.call(element, nextValue);
            element.dispatchEvent(new Event('input', {{ bubbles: true }}));
            if (element.value !== nextValue) {{
                throw new Error('controlled input rejected update: ' + selector);
            }}
        }})()""",
    )


async def click(browser: Browser, selector: str) -> None:
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const element = document.querySelector({json.dumps(selector)});
                return Boolean(element && !element.disabled);
            }})()""",
        ),
        f"enabled control {selector}",
    )
    await evaluate(
        browser,
        f"""(() => {{
            const element = document.querySelector({json.dumps(selector)});
            if (!element || element.disabled) {{
                throw new Error('control unavailable: ' + {json.dumps(selector)});
            }}
            element.click();
        }})()""",
    )


async def set_file_input(browser: Browser, selector: str, path: Path) -> None:
    await browser.call("DOM.enable")
    document = await browser.call("DOM.getDocument", {"depth": -1})
    selected = await browser.call(
        "DOM.querySelector",
        {"nodeId": document["root"]["nodeId"], "selector": selector},
    )
    node_id = selected.get("nodeId")
    if not node_id:
        raise AssertionError(f"missing file input: {selector}")
    await browser.call(
        "DOM.setFileInputFiles",
        {"nodeId": node_id, "files": [str(path)]},
    )
    await evaluate(
        browser,
        f"document.querySelector({json.dumps(selector)})"
        ".dispatchEvent(new Event('change', { bubbles: true }))",
    )


async def ensure_tech_metrics_open(browser: Browser) -> None:
    visible = await evaluate(
        browser,
        "Boolean(document.querySelector('[data-testid=\"classroom-tech-metrics\"]'))",
    )
    if not visible:
        await click(browser, '[data-testid="classroom-toggle-tech"]')
        await wait_for(
            lambda: evaluate(
                browser,
                "Boolean(document.querySelector('[data-testid=\"classroom-tech-metrics\"]'))",
            ),
            "collapsible technical metrics panel",
        )


async def select_peer(browser: Browser, node_id: str) -> None:
    row_selector = f'[data-testid="conversation-row"][data-peer-node-id={json.dumps(node_id)}]'
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const button = document.querySelector({json.dumps(row_selector)});
                return Boolean(button && !button.disabled);
            }})()""",
        ),
        f"enabled peer {node_id}",
    )
    await evaluate(
        browser,
        f"""(() => {{
            const button = document.querySelector({json.dumps(row_selector)});
            if (!button) throw new Error('missing peer: ' + {json.dumps(node_id)});
            button.click();
        }})()""",
    )
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const button = document.querySelector({json.dumps(row_selector)});
                return Boolean(button && button.classList.contains('selected'));
            }})()""",
        ),
        f"selected peer {node_id}",
    )


async def current_identity(browser: Browser) -> tuple[str, str]:
    result = await evaluate(
        browser,
        """(() => {
            const el = document.querySelector('[data-testid="classroom-identity-node-id"]');
            return el ? [el.textContent.trim(), el.dataset.virtualMac || ''] : null;
        })()""",
    )
    assert result and result[0] and result[1], f"missing browser identity: {result}"
    return str(result[0]), str(result[1])


async def outgoing_status(browser: Browser, destination_mac: str) -> dict[str, Any]:
    await ensure_tech_metrics_open(browser)
    return await evaluate(
        browser,
        f"""(() => {{
            const mac = {json.dumps(destination_mac)};
            const articles = [...document.querySelectorAll(
                '[data-testid="chat-message-outgoing"]'
            )].filter(el => el.dataset.destinationMac === mac);
            const records = articles.map(el => ({{
                state: el.dataset.state ?? '',
                attempts: Number(el.dataset.attempts ?? '0'),
                retransmissions: Number(el.dataset.retransmissions ?? '0'),
                rttMs: el.dataset.rttMs ?? '',
            }}));
            const delivered = records.filter(item => item.state === 'DELIVERED');
            const failed = records.filter(
                item => item.state === 'FAILED' || item.state === 'CANCELLED'
            );
            const deliveredMetric = Number(
                document.querySelector('[data-testid="metric-delivered"] strong')
                    ?.textContent?.trim() ?? '0'
            );
            const retransmissionsMetric =
                document.querySelector('[data-testid="metric-retransmissions-crc"] strong')
                    ?.textContent?.trim() ?? '';
            const input = document.querySelector('[data-testid="classroom-message-input"]');
            return {{
                deliveredCount: delivered.length,
                deliveredRecords: delivered,
                failedRecords: failed,
                deliveredMetric,
                retransmissionsMetric,
                inputDisabled: input ? input.disabled : true,
            }};
        }})()""",
    )


async def wait_for_delivered(
    browser: Browser,
    destination_mac: str,
    before: dict[str, Any],
    description: str,
    *,
    min_attempts: int = 1,
) -> dict[str, Any]:
    async def check():
        status = await outgoing_status(browser, destination_mac)
        if len(status["failedRecords"]) > len(before["failedRecords"]):
            raise AssertionError(
                f"{description} entered FAILED state: {status['failedRecords']}"
            )
        if (
            status["deliveredCount"] == before["deliveredCount"] + 1
            and status["deliveredMetric"] >= before["deliveredMetric"] + 1
            and not status["inputDisabled"]
        ):
            latest = status["deliveredRecords"][-1]
            if int(latest["attempts"]) >= min_attempts:
                return status
        return None

    return await wait_for(check, description)


async def wait_for_connected(browser: Browser, alias: str) -> None:
    await wait_for(
        lambda: evaluate(
            browser,
            "document.querySelector('[data-testid=\"classroom-connection-state\"]')"
            "?.dataset.state === 'CONNECTED'",
        ),
        f"Browser Agent engine connection for {alias}",
    )


async def join(browser: Browser, alias: str, *, code: str = CODE) -> None:
    stage = "navigate"
    try:
        nav_token: str | None = uuid4().hex
        try:
            await evaluate(
                browser,
                f"window.__netforgePendingNav = {json.dumps(nav_token)};",
            )
        except RuntimeError:
            nav_token = None
        await browser.navigate("/join")
        stage = "wait_for_join_ready"
        await wait_for_join_ready(browser, nav_token=nav_token)
        stage = "fill_inputs"
        await set_input(browser, '[data-testid="join-alias"]', alias)
        await set_input(browser, '[data-testid="join-code"]', code)
        stage = "submit_join"
        await click(browser, '[data-testid="join-network"]')
        stage = "wait_for_connected"
        await wait_for_connected(browser, alias)

        async def registered_on_server() -> bool:
            nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
            return any(
                node["client_type"] == "browser"
                and node["status"] != "offline"
                and alias in node["node_id"]
                for node in nodes
            )

        stage = "server_registration"
        await wait_for(registered_on_server, f"server registration for {alias}")
    except Exception as error:
        paths = await capture_join_diagnostics(browser, alias, stage, error)
        raise AssertionError(
            f"{error} (diagnostics={paths['diagnostics']}, "
            f"screenshot={paths['screenshot']})"
        ) from error


def request_json(path: str, method: str = "GET", body=None, admin: bool = False):
    raw = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(SERVER + path, data=raw, method=method)
    request.add_header("Accept", "application/json")
    if raw is not None:
        request.add_header("Content-Type", "application/json")
    if admin:
        request.add_header("X-NetForge-Admin-Token", ADMIN)
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)


def _open_chrome_tab(path: str) -> dict[str, Any]:
    url = f"{DEBUG}/json/new?{urllib.parse.quote(FRONTEND + path, safe=':/?=&')}"
    request = urllib.request.Request(url, method="PUT")
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.load(response)


async def new_page(path: str = "/join") -> DiagnosticBrowser:
    target = await asyncio.to_thread(_open_chrome_tab, path)
    browser = DiagnosticBrowser(target["webSocketDebuggerUrl"])
    await browser.__aenter__()
    return browser


async def main() -> None:
    page_a = await new_page()
    page_b = await new_page()
    try:
        await join(page_a, "Alice")
        await join(page_b, "Bob")
        nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
        browser_nodes = [node for node in nodes if node["client_type"] == "browser"]
        assert len(browser_nodes) == 2
        node_a = next(node for node in browser_nodes if "Alice" in node["node_id"])
        node_b = next(node for node in browser_nodes if "Bob" in node["node_id"])

        # Technical metrics must start collapsed by default
        assert not await evaluate(
            page_a,
            "Boolean(document.querySelector('[data-testid=\"classroom-tech-metrics\"]'))",
        )

        await wait_for(
            lambda: evaluate(
                page_a,
                "Boolean(document.querySelector("
                "'[data-testid=\"conversation-row\"]"
                f"[data-peer-node-id={json.dumps(node_b['node_id'])}]'))",
            ),
            "Alice peer discovery",
        )

        # Unread count + A-B vs A-C isolation
        await unread_and_isolation(page_a, page_b, node_a, node_b)

        bob_mac = str(node_b["virtual_mac"])
        before_b2b = await outgoing_status(page_a, bob_mac)
        await select_peer(page_a, str(node_b["node_id"]))
        await select_peer(page_b, str(node_a["node_id"]))
        await set_input(
            page_a,
            '[data-testid="classroom-message-input"]',
            "Classroom Browser to Browser",
        )
        await click(page_a, '[data-testid="classroom-send-message"]')
        await page_b.wait_text("Classroom Browser to Browser")
        await wait_for_delivered(page_a, bob_mac, before_b2b, "Browser to Browser ACK")

        file_payload = await browser_file_transfer(page_a, page_b, node_a, node_b)
        await browser_to_native(page_a)
        await retransmission(page_a, node_a, node_b)
        await vlan_visibility(page_a, node_b)
        await page_a.screenshot("classroom-participants.png")

        await reload_and_verified_file_recovery(page_b, node_a, node_b, file_payload)
        await admission_security()
        await rejected_admission_preserves_history(page_b, node_b)
        await cross_tab_exclusion(page_a, page_b, node_b)
        await effective_deletion(page_b, node_a)
        await mobile_view(page_b)
        await server_dashboard()
        print("PASS NetForge Classroom core acceptance")
    finally:
        await page_b.__aexit__(None, None, None)
        await page_a.__aexit__(None, None, None)


async def unread_and_isolation(
    page_a: Browser,
    page_b: Browser,
    node_a: dict[str, Any],
    node_b: dict[str, Any],
) -> None:
    await select_peer(page_a, "NATIVE-CLASSROOM")
    await select_peer(page_b, str(node_a["node_id"]))
    await set_input(
        page_b,
        '[data-testid="classroom-message-input"]',
        "Unread private ping from Bob",
    )
    await click(page_b, '[data-testid="classroom-send-message"]')

    bob_row_sel = (
        '[data-testid="conversation-row"]'
        f'[data-peer-node-id={json.dumps(node_b["node_id"])}]'
    )
    await wait_for(
        lambda: evaluate(
            page_a,
            f"""(() => {{
                const row = document.querySelector({json.dumps(bob_row_sel)});
                const badge = row?.querySelector('[data-testid="conversation-unread"]');
                return badge?.textContent?.trim() === '1';
            }})()""",
        ),
        "unread indicator increment for Bob on Alice",
    )
    assert not await evaluate(
        page_a,
        "document.querySelector('[data-testid=\"classroom-message-list\"]')"
        "?.innerText.includes('Unread private ping from Bob')",
    )
    await select_peer(page_a, str(node_b["node_id"]))
    await page_a.wait_text("Unread private ping from Bob")
    await wait_for(
        lambda: evaluate(
            page_a,
            f"""(() => {{
                const row = document.querySelector({json.dumps(bob_row_sel)});
                return !row?.querySelector('[data-testid="conversation-unread"]');
            }})()""",
        ),
        "unread indicator cleared on conversation open",
    )


async def browser_file_transfer(
    sender: Browser,
    receiver: Browser,
    sender_node: dict[str, Any],
    receiver_node: dict[str, Any],
) -> bytes:
    payload = bytes(range(256)) * 4 + b"NetForge Browser file acceptance"
    source = EVIDENCE / "classroom-browser-source.bin"
    download_dir = EVIDENCE / "browser-downloads"
    await asyncio.to_thread(download_dir.mkdir, parents=True, exist_ok=True)
    await asyncio.to_thread(source.write_bytes, payload)
    await asyncio.to_thread(
        request_json,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": "drop_ack",
            "source_node_id": sender_node["node_id"],
            "destination_node_id": receiver_node["node_id"],
            "frame_type": "FILE_CHUNK",
        },
        True,
    )
    await set_file_input(sender, '[data-testid="classroom-file-input"]', source)
    await click(sender, '[data-testid="classroom-file-send"]')

    async def sent_with_retry() -> bool:
        return bool(
            await evaluate(
                sender,
                """(() => {
                    const item = document.querySelector(
                        '[data-testid="chat-file-outgoing"]'
                    );
                    if (!item || item.dataset.transferStatus !== 'COMPLETED') return false;
                    return Number(item.dataset.retransmissions ?? '0') >= 1;
                })()""",
            )
        )

    await wait_for(sent_with_retry, "browser file delivered with retransmission", timeout=30)
    await wait_for(
        lambda: evaluate(
            receiver,
            "document.querySelector('[data-testid=\"chat-file-incoming\"]')"
            "?.dataset.transferStatus === 'COMPLETED'",
        ),
        "browser file verified by receiver",
        timeout=30,
    )
    await receiver.call(
        "Browser.setDownloadBehavior",
        {"behavior": "allow", "downloadPath": str(download_dir)},
    )
    await click(receiver, '[data-testid="classroom-file-download"]')
    downloaded = download_dir / source.name

    async def download_complete() -> bool:
        return await asyncio.to_thread(downloaded.is_file)

    await wait_for(download_complete, "verified browser file download", timeout=15)
    downloaded_payload = await asyncio.to_thread(downloaded.read_bytes)
    assert sha256(downloaded_payload).digest() == sha256(payload).digest()
    return payload


async def browser_to_native(browser: Browser) -> None:
    nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
    native_node = next(
        (node for node in nodes if node["node_id"] == "NATIVE-CLASSROOM"),
        None,
    )
    assert native_node is not None, f"NATIVE-CLASSROOM missing from /nodes: {nodes}"
    native_mac = str(native_node["virtual_mac"])
    await wait_for(
        lambda: evaluate(
            browser,
            "Boolean(document.querySelector("
            "'[data-testid=\"conversation-row\"][data-peer-node-id=\"NATIVE-CLASSROOM\"]'))",
        ),
        "NATIVE-CLASSROOM peer discovery",
    )
    before = await outgoing_status(browser, native_mac)
    await select_peer(browser, "NATIVE-CLASSROOM")
    assert not await evaluate(
        browser,
        "document.querySelector('[data-testid=\"classroom-message-list\"]')"
        "?.innerText.includes('Classroom Browser to Browser')",
    )
    await set_input(
        browser,
        '[data-testid="classroom-message-input"]',
        "Classroom Browser to Native",
    )
    await click(browser, '[data-testid="classroom-send-message"]')

    async def native_received() -> bool:
        native = await asyncio.to_thread(
            http_json, "http://127.0.0.1:8001/api/v1/snapshot"
        )
        return any(
            item["payload_text"] == "Classroom Browser to Native"
            for item in native["received_messages"]
        )

    await wait_for(native_received, "Browser to Native application delivery")
    await wait_for_delivered(browser, native_mac, before, "Browser to Native ACK")


async def retransmission(
    browser: Browser, node_a: dict[str, object], node_b: dict[str, object]
) -> None:
    _, rule = await asyncio.to_thread(
        request_json,
        "/api/v1/faults",
        "POST",
        {
            "fault_type": "drop_ack",
            "source_node_id": node_a["node_id"],
            "destination_node_id": node_b["node_id"],
            "frame_type": "DATA",
        },
        True,
    )
    try:
        bob_mac = str(node_b["virtual_mac"])
        await select_peer(browser, str(node_b["node_id"]))
        before = await outgoing_status(browser, bob_mac)
        await set_input(
            browser,
            '[data-testid="classroom-message-input"]',
            "Classroom ACK loss",
        )
        await click(browser, '[data-testid="classroom-send-message"]')
        await ensure_tech_metrics_open(browser)
        await wait_for(
            lambda: evaluate(
                browser,
                "(() => { const el = document.querySelector("
                "'[data-testid=\"metric-retransmissions-crc\"] strong'); "
                "return Boolean(el && el.textContent && !el.textContent.startsWith('0 /')); })()",
            ),
            "visible retransmission metric",
        )
        await wait_for_delivered(
            browser,
            bob_mac,
            before,
            "retransmitted message ACK",
            min_attempts=2,
        )
    finally:
        await asyncio.to_thread(
            request_json, f"/api/v1/faults/{rule['rule_id']}", "DELETE", None, True
        )


async def vlan_visibility(browser: Browser, node_b: dict[str, object]) -> None:
    row_sel = (
        '[data-testid="conversation-row"]'
        f'[data-peer-node-id={json.dumps(str(node_b["node_id"]))}]'
    )
    try:
        status, _ = await asyncio.to_thread(
            request_json,
            f"/api/v1/nodes/{node_b['node_id']}/vlan",
            "PUT",
            {"vlan_id": 20},
            True,
        )
        assert status == 200
        await wait_for(
            lambda: evaluate(
                browser,
                f"""(() => {{
                    const row = document.querySelector({json.dumps(row_sel)});
                    return row?.dataset.incompatibleVlan === 'true'
                        && row?.dataset.peerVlan === '20';
                }})()""",
            ),
            "incompatible VLAN 20 state on peer row",
        )
        await select_peer(browser, str(node_b["node_id"]))
        await wait_for(
            lambda: evaluate(
                browser,
                "Boolean("
                "document.querySelector('[data-testid=\"classroom-message-input\"]')?.disabled"
                " && document.querySelector('[data-testid=\"classroom-send-message\"]')?.disabled"
                ")",
            ),
            "composer disabled for incompatible VLAN peer",
        )
    finally:
        await asyncio.to_thread(
            request_json,
            f"/api/v1/nodes/{node_b['node_id']}/vlan",
            "PUT",
            {"vlan_id": 10},
            True,
        )
    await wait_for(
        lambda: evaluate(
            browser,
            f"""(() => {{
                const row = document.querySelector({json.dumps(row_sel)});
                const input = document.querySelector('[data-testid="classroom-message-input"]');
                return row?.dataset.incompatibleVlan === 'false' && input && !input.disabled;
            }})()""",
        ),
        "composer re-enabled after returning to VLAN 10",
    )


async def reload_and_verified_file_recovery(
    page_b: Browser,
    node_a: dict[str, Any],
    node_b: dict[str, Any],
    expected_payload: bytes,
) -> None:
    previous_session = str(node_b["session_id"])
    stage = "reload"
    try:
        nav_token = uuid4().hex
        await evaluate(
            page_b,
            f"window.__netforgePendingNav = {json.dumps(nav_token)};",
        )
        await page_b.call("Page.reload")
        stage = "wait_for_join_ready"
        await wait_for_join_ready(page_b, nav_token=nav_token)
        stage = "verify_preferred_alias_and_history"
        await wait_for(
            lambda: evaluate(
                page_b,
                "document.querySelector('[data-testid=\"join-alias\"]')?.value === 'Bob' && "
                "Boolean(document.querySelector('[data-testid=\"classroom-offline-history\"]'))",
            ),
            "preferred alias Bob and offline history after reload",
        )

        async def previous_session_closed() -> bool:
            nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
            return all(
                node["session_id"] != previous_session or node["status"] == "offline"
                for node in nodes
            )

        stage = "previous_session_closed"
        await wait_for(previous_session_closed, "old session cleanup after reload")
        stage = "rejoin_after_reload"
        await set_input(page_b, '[data-testid="join-code"]', CODE)
        await click(page_b, '[data-testid="join-network"]')
        await wait_for_connected(page_b, "Bob")
    except Exception as error:
        paths = await capture_join_diagnostics(page_b, "Bob-reload", stage, error)
        raise AssertionError(
            f"{error} (diagnostics={paths['diagnostics']}, "
            f"screenshot={paths['screenshot']})"
        ) from error

    restored_node_id, restored_mac = await current_identity(page_b)
    assert restored_node_id == str(node_b["node_id"])
    assert restored_mac == str(node_b["virtual_mac"])

    await select_peer(page_b, str(node_a["node_id"]))
    await page_b.wait_text("Classroom Browser to Browser")
    await wait_for(
        lambda: evaluate(
            page_b,
            "Boolean(document.querySelector('[data-testid=\"chat-file-incoming\"]"
            "[data-transfer-status=\"COMPLETED\"]'))",
        ),
        "restored completed file in unified timeline",
    )

    restored_dir = EVIDENCE / "browser-downloads-restored"
    await asyncio.to_thread(restored_dir.mkdir, parents=True, exist_ok=True)
    await page_b.call(
        "Browser.setDownloadBehavior",
        {"behavior": "allow", "downloadPath": str(restored_dir)},
    )
    await click(page_b, '[data-testid="classroom-file-download"]')
    restored_file = restored_dir / "classroom-browser-source.bin"
    await wait_for(
        lambda: asyncio.to_thread(restored_file.is_file),
        "restored verified file download",
        timeout=15,
    )
    restored_bytes = await asyncio.to_thread(restored_file.read_bytes)
    assert sha256(restored_bytes).digest() == sha256(expected_payload).digest()


async def admission_security() -> None:
    status, _ = await asyncio.to_thread(
        request_json,
        "/api/v1/classroom/admissions",
        "POST",
        {"node_id": "wrong-code", "virtual_mac": "02:4E:46:00:30:01", "code": "wrong"},
    )
    assert status == 403
    async with connect(
        "ws://127.0.0.1:8000/ws", origin="http://127.0.0.1:5173"
    ) as websocket:
        await websocket.send(
            encode_control(
                Hello(
                    request_id=uuid4(),
                    protocol_version=1,
                    node_id="bypass",
                    virtual_mac="02:4E:46:00:30:02",
                    client_type="browser",
                )
            )
        )
        rejected = decode_control(await websocket.recv())
        assert isinstance(rejected, Error) and rejected.code == "ADMISSION_REJECTED"
    status, _ = await asyncio.to_thread(
        request_json,
        "/api/v1/classroom/admissions",
        "POST",
        {"node_id": "over-limit", "virtual_mac": "02:4E:46:00:30:03", "code": CODE},
    )
    assert status == 409


async def rejected_admission_preserves_history(
    page_b: Browser, node_b: dict[str, Any]
) -> None:
    stage = "disconnect"
    try:
        await click(page_b, '[data-testid="classroom-disconnect"]')
        await wait_for_join_ready(page_b)
        await wait_for(
            lambda: evaluate(
                page_b,
                "Boolean(document.querySelector('[data-testid=\"join-network\"]')) && "
                "Boolean(document.querySelector('[data-testid=\"classroom-offline-history\"]'))",
            ),
            "offline consultable history after disconnect",
        )
        stage = "submit_wrong_code"
        await set_input(page_b, '[data-testid="join-alias"]', "Bob")
        await set_input(page_b, '[data-testid="join-code"]', "wrong-code")
        await click(page_b, '[data-testid="join-network"]')
        await wait_for(
            lambda: evaluate(
                page_b,
                "Boolean(document.querySelector('[data-testid=\"join-error\"]'))",
            ),
            "rejected admission alert",
        )
        assert await evaluate(
            page_b,
            "Boolean(document.querySelector('[data-testid=\"classroom-offline-history\"]'))",
        )
        stage = "rejoin_valid_code"
        await set_input(page_b, '[data-testid="join-code"]', CODE)
        await click(page_b, '[data-testid="join-network"]')
        await wait_for_connected(page_b, "Bob")
    except Exception as error:
        paths = await capture_join_diagnostics(page_b, "Bob-rejected", stage, error)
        raise AssertionError(
            f"{error} (diagnostics={paths['diagnostics']}, "
            f"screenshot={paths['screenshot']})"
        ) from error
    restored_id, _ = await current_identity(page_b)
    assert restored_id == str(node_b["node_id"])


async def cross_tab_exclusion(
    page_a: Browser, page_b: Browser, node_b: dict[str, Any]
) -> None:
    # Disconnect Alice to free a session slot under max_sessions=3
    try:
        await click(page_a, '[data-testid="classroom-disconnect"]')
        await wait_for_join_ready(page_a, require_code=False)
    except Exception as error:
        paths = await capture_join_diagnostics(
            page_a, "Alice-disconnect", "disconnect", error
        )
        raise AssertionError(
            f"{error} (diagnostics={paths['diagnostics']}, "
            f"screenshot={paths['screenshot']})"
        ) from error

    page_b2 = await new_page("/join")
    try:
        await join(page_b2, "Bob")
        second_node_id, second_mac = await current_identity(page_b2)
        first_node_id, first_mac = await current_identity(page_b)
        assert first_node_id == str(node_b["node_id"])
        assert second_node_id != first_node_id
        assert second_mac != first_mac
        assert await evaluate(
            page_b,
            "document.querySelector('[data-testid=\"classroom-connection-state\"]')"
            "?.dataset.state === 'CONNECTED'",
        )
    finally:
        await page_b2.__aexit__(None, None, None)


async def effective_deletion(page_b: Browser, node_a: dict[str, Any]) -> None:
    bob_node_id, _ = await current_identity(page_b)
    await select_peer(page_b, str(node_a["node_id"]))
    await evaluate(page_b, "window.confirm = () => true;")
    await click(page_b, '[data-testid="classroom-delete-conversation"]')
    await asyncio.sleep(1.5)
    assert not await evaluate(
        page_b,
        "document.body.innerText.includes('Classroom Browser to Browser')",
    )
    stage = "reload_after_deletion"
    try:
        nav_token = uuid4().hex
        await evaluate(
            page_b,
            f"window.__netforgePendingNav = {json.dumps(nav_token)};",
        )
        await page_b.call("Page.reload")
        stage = "wait_for_join_ready"
        await wait_for_join_ready(page_b, nav_token=nav_token)

        async def bob_session_closed() -> bool:
            nodes = (await asyncio.to_thread(request_json, "/nodes"))[1]["nodes"]
            return all(
                node["node_id"] != bob_node_id or node["status"] == "offline"
                for node in nodes
            )

        stage = "bob_session_closed"
        await wait_for(bob_session_closed, "previous Bob session closed before rejoin")
        stage = "rejoin_after_deletion"
        await set_input(page_b, '[data-testid="join-code"]', CODE)
        await click(page_b, '[data-testid="join-network"]')
        await wait_for_connected(page_b, "Bob")
    except Exception as error:
        paths = await capture_join_diagnostics(page_b, "Bob-deletion", stage, error)
        raise AssertionError(
            f"{error} (diagnostics={paths['diagnostics']}, "
            f"screenshot={paths['screenshot']})"
        ) from error
    await asyncio.sleep(0.5)
    assert not await evaluate(
        page_b,
        "document.body.innerText.includes('Classroom Browser to Browser')",
    )


async def mobile_view(browser: Browser) -> None:
    await browser.call(
        "Emulation.setDeviceMetricsOverride",
        {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
    )
    assert await evaluate(
        browser, "document.documentElement.scrollWidth <= window.innerWidth"
    )
    await select_peer(browser, "NATIVE-CLASSROOM")
    await wait_for(
        lambda: evaluate(
            browser,
            "(() => { const btn = document.querySelector('[data-testid=\"conversation-back\"]'); "
            "return Boolean(btn && btn.offsetParent !== null); })()",
        ),
        "mobile back button visible when conversation selected",
    )
    await click(browser, '[data-testid="conversation-back"]')
    assert await evaluate(
        browser, "document.documentElement.scrollWidth <= window.innerWidth"
    )
    leaked = await evaluate(
        browser,
        "document.documentElement.innerHTML.includes('netforge-classroom-admin') || "
        "JSON.stringify(Object.entries(localStorage)).includes('netforge-classroom-admin') || "
        "JSON.stringify(Object.entries(sessionStorage)).includes('netforge-classroom-admin')",
    )
    assert not leaked
    await browser.screenshot("classroom-mobile.png")


async def server_dashboard() -> None:
    dashboard = await new_page("/server/classroom")
    try:
        await dashboard.navigate("/server/classroom")
        await wait_for(
            lambda: evaluate(
                dashboard,
                "(() => { const img = document.querySelector('img.classroom-qr'); "
                "return Boolean(img && img.complete && img.naturalWidth > 0 "
                "&& img.src.startsWith('data:image/png;base64,')); })()",
            ),
            "local QR rendering",
        )
        active_nav_count = await evaluate(
            dashboard,
            "document.querySelectorAll('.nav-link.active').length",
        )
        assert active_nav_count == 1
        text = await dashboard.text()
        assert "Switch lógico NFP" in text
        assert "WLAN física" in text
        assert "browser" in text and "native" in text
        await dashboard.screenshot("classroom-server-dashboard.png")

        await dashboard.navigate("/server/flow")
        await wait_for(
            lambda: evaluate(
                dashboard,
                "document.querySelectorAll('.nav-link.active').length === 1 && "
                "Boolean(document.querySelector('[data-testid=\"flow-learning-context\"]'))",
            ),
            "single active nav link and flow learning context on /server/flow",
        )
        learning_open = await evaluate(
            dashboard,
            "document.querySelector('[data-testid=\"flow-learning-details\"]')?.open ?? false",
        )
        assert learning_open is False
    finally:
        await dashboard.__aexit__(None, None, None)


if __name__ == "__main__":
    asyncio.run(main())

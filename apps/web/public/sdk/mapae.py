"""Mapae Marketplace for Python 3.10+. No third-party packages, wallet or API key."""
import json
import re
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

_ORIGIN = "https://marketplace.mapae.io"
_API = _ORIGIN + "/api/marketplace"


class MapaeError(Exception):
    def __init__(self, status: int, code: str, retry_after: str | None = None):
        super().__init__(code)
        self.status = status
        self.retry_after = retry_after


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _name(value: str) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", value):
        raise ValueError("invalid_id")
    return value


def _request(path: str, data: dict | None = None) -> dict:
    request = Request(_API + path, headers={"Accept": "application/json", "User-Agent": "Mapae-Python/1.0"})
    if data is not None:
        request.add_header("Origin", _ORIGIN)
        request.add_header("Content-Type", "application/json")
        request.data = json.dumps(data, ensure_ascii=False).encode()
    try:
        with build_opener(_NoRedirect()).open(request, timeout=35) as response:
            return json.load(response)
    except HTTPError as error:
        with error:
            try:
                code = json.load(error)["error"]["code"]
            except (ValueError, KeyError, TypeError):
                code = "invalid_response"
            raise MapaeError(error.code, code, error.headers.get("Retry-After")) from None


def shops(after: str | None = None) -> dict:
    """Pass next as after until next is None."""
    return _request("/shops" if after is None else "/shops?after=" + _name(after))


def shelf(slug: str) -> dict:
    return _request("/shops/" + _name(slug))


def quote(slug: str, key: str) -> dict:
    return _request("/quote", {"slug": _name(slug), "key": _name(key)})


def diagnose(listing: dict, values: dict[str, str] | None = None) -> dict:
    """Check an unsigned 402 against a quote. Never sends a payment."""
    return _request("/diagnose", {"listing": listing, "values": values or {}})


def data(tool: str, value: str | None = None) -> dict:
    args = {"tool": tool}
    if value is not None:
        args["value"] = value
    return _request("/data", args)


def text(tool: str, prompt: str, locale: str = "en") -> dict:
    return _request("/agent", {"tool": tool, "prompt": prompt, "locale": locale,
                              "previous": "", "candidates": []})


def checkout_url(slug: str, key: str, locale: str = "en") -> str:
    """A human reviews the offer and signs in the marketplace."""
    return _ORIGIN + ("/ko" if locale == "ko" else "/") + "#buy/" + _name(slug) + "/" + _name(key)

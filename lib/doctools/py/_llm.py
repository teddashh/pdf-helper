"""Asking a language model, addressed by role rather than by model name.

Which model sits behind a role, and which environment variable holds each
provider's key, is written once in lib/ai/agents.config.json. The deck pipeline
reads that file from Node and this reads the same one, so re-pointing a role
moves both at the same time instead of leaving two lists to drift apart.

Set PPTX_ROLE_<ROLE>=provider:model to override a role for one run, and
LLM_BASE_<PROVIDER> to send a provider somewhere else -- an internal gateway,
or a stub in the tests.
"""

import json
import os
import re
import urllib.error
import urllib.request

from _worker import WorkerError

__all__ = ["as_json", "chat", "resolve"]

CONFIG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "ai", "agents.config.json"
)
TIMEOUT = float(os.environ.get("PPTX_LLM_TIMEOUT_MS") or 120_000) / 1000
AGENT = "PDF-Helper/1.0"

# The reasoning families renamed max_tokens and accept only the default
# temperature; the ordinary chat models keep the original contract.
REASONING_RE = re.compile(r"^(gpt-5|o\d)", re.IGNORECASE)

_config = None


def _settings():
    global _config
    if _config is None:
        try:
            with open(CONFIG_PATH, encoding="utf-8") as handle:
                _config = json.load(handle)
        except (OSError, json.JSONDecodeError) as exc:
            raise WorkerError(
                "the server's model configuration is missing or unreadable", "no_llm_config"
            ) from exc
    return _config


def resolve(role):
    """The provider and model a role names, honouring the environment override."""
    override = os.environ.get("PPTX_ROLE_" + str(role).upper())
    if override:
        provider, _, model = override.partition(":")
        return provider, model
    roles = _settings().get("roles") or {}
    if role not in roles:
        raise WorkerError(f"no model is configured for the '{role}' role", "bad_role")
    return roles[role].get("provider"), roles[role].get("model")


def _provider(name):
    providers = _settings().get("providers") or {}
    if name not in providers:
        raise WorkerError(f"'{name}' is not a model provider this knows", "bad_provider")
    cfg = dict(providers[name])
    base = os.environ.get("LLM_BASE_" + str(name).upper())
    if base:
        cfg["base_url"] = base.rstrip("/")
    return cfg


def _key(provider, cfg):
    variable = cfg.get("api_key_env") or ""
    key = os.environ.get(variable)
    if not key or not key.strip():
        raise WorkerError(
            f"this tool needs a {provider} API key, and the server has no {variable} set",
            "no_api_key",
        )
    return key


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    """Credentials and document data belong only at the configured endpoint."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _post(url, headers, body):
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={"content-type": "application/json", "user-agent": AGENT, **headers},
    )
    try:
        with urllib.request.build_opener(_NoRedirects).open(request, timeout=TIMEOUT) as response:
            raw = response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        # The body carries the reason -- a rate limit, a model that is gone --
        # and is worth more than the status line on its own. The key travels in
        # a header, never the URL, so nothing secret can come back in it.
        detail = exc.read().decode("utf-8", "replace")[:300]
        raise WorkerError(
            f"the model service refused the request ({exc.code}): {detail}", "llm_failed"
        ) from exc
    except OSError as exc:
        raise WorkerError(
            f"the model service could not be reached: {exc}", "llm_unreachable"
        ) from exc
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise WorkerError(
            "the model service replied with something that is not JSON", "llm_failed"
        ) from exc


def _anthropic(cfg, model, system, prompt, json_out, max_tokens, temperature):
    if json_out and system:
        system += "\n\nRespond with ONLY a single valid JSON object, no prose and no markdown fences."
    body = {
        "model": model,
        "max_tokens": max_tokens or 4096,
        "messages": [{"role": "user", "content": prompt}],
    }
    if system:
        body["system"] = system
    if temperature is not None:
        body["temperature"] = temperature
    data = _post(
        f"{cfg['base_url']}/messages",
        {
            "x-api-key": _key("anthropic", cfg),
            "anthropic-version": cfg.get("version", "2023-06-01"),
        },
        body,
    )
    return "".join(
        block.get("text", "")
        for block in (data.get("content") or [])
        if block.get("type") == "text"
    )


def _openai(cfg, model, system, prompt, json_out, max_tokens, temperature):
    messages = [{"role": "system", "content": system}] if system else []
    messages.append({"role": "user", "content": prompt})
    reasoning = bool(REASONING_RE.match(str(model)))
    body = {"model": model, "messages": messages}
    if max_tokens:
        body["max_completion_tokens" if reasoning else "max_tokens"] = max_tokens
    if temperature is not None and not reasoning:
        body["temperature"] = temperature
    if json_out:
        body["response_format"] = {"type": "json_object"}
    data = _post(
        f"{cfg['base_url']}/chat/completions",
        {"authorization": "Bearer " + _key("openai", cfg)},
        body,
    )
    choice = (data.get("choices") or [{}])[0]
    return (choice.get("message") or {}).get("content") or ""


def _google(cfg, model, system, prompt, json_out, max_tokens, temperature):
    body = {"contents": [{"role": "user", "parts": [{"text": prompt}]}], "generationConfig": {}}
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    if max_tokens:
        body["generationConfig"]["maxOutputTokens"] = max_tokens
    if temperature is not None:
        body["generationConfig"]["temperature"] = temperature
    if json_out:
        body["generationConfig"]["responseMimeType"] = "application/json"
    data = _post(
        f"{cfg['base_url']}/models/{model}:generateContent",
        {"x-goog-api-key": _key("google", cfg)},
        body,
    )
    candidate = (data.get("candidates") or [{}])[0]
    parts = (candidate.get("content") or {}).get("parts") or []
    return "".join(part.get("text", "") for part in parts)


PROVIDERS = {"anthropic": _anthropic, "openai": _openai, "google": _google}


def chat(role, prompt, system=None, json_out=False, max_tokens=None, temperature=None):
    """One turn with the model behind `role`, returning what it said."""
    provider, model = resolve(role)
    speak = PROVIDERS.get(provider)
    if not speak:
        raise WorkerError(f"'{provider}' is not a model provider this knows", "bad_provider")
    return speak(_provider(provider), model, system, prompt, json_out, max_tokens, temperature)


FENCED_RE = re.compile(r"^```(?:json)?\s*([\s\S]*?)\s*```$")


def as_json(text):
    """A reply parsed as JSON, forgiving the fences models like to add."""
    cleaned = str(text or "").strip()
    fenced = FENCED_RE.match(cleaned)
    if fenced:
        cleaned = fenced.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        found = re.search(r"[\{\[][\s\S]*[\}\]]", cleaned)
        if found:
            try:
                return json.loads(found.group(0))
            except json.JSONDecodeError:
                pass
    raise WorkerError("the model did not answer in the form it was asked for", "llm_garbled")

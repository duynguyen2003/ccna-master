"""One metered eval call: analyze input on stdin, receipt on stdout. No retries."""

import asyncio
import dataclasses
import json
import os
import sys
import time

import httpx

from app.config import Settings
from app.errors import ServiceError
from app.gemini import GeminiAdapter
from app.policy import GEMINI_VERSIONS, POLICY


async def main():
    payload = json.loads(sys.stdin.buffer.read())
    # Comparison runs change this short-lived process only, never the app policy.
    trial = json.loads(os.environ.get("EVAL_TRIAL", "null"))
    if trial:
        POLICY.update(trial["policy"])
        GEMINI_VERSIONS["modelVersion"] = POLICY["model"]
        GEMINI_VERSIONS["priceVersion"] = POLICY["priceVersion"]
    settings = Settings(
        mode="gemini",
        service_secret="eval-only-" + "x" * 32,
        live_enabled=True,
        api_key=os.environ["GEMINI_API_KEY"],
        max_request_ms=55000,
    )
    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(follow_redirects=False, timeout=50, trust_env=False) as client:
            adapter = GeminiAdapter(settings, client)
            prepared = await adapter.prepare(payload)
            if trial:
                config = {
                    **prepared.request["generationConfig"],
                    "maxOutputTokens": POLICY["maxTotalOutputTokens"],
                }
                prepared = dataclasses.replace(
                    prepared, request={**prepared.request, "generationConfig": config}
                )
            receipt = await adapter.generate(payload, prepared)
        result = {"receipt": receipt}
    except ServiceError as error:
        result = {"error": str(getattr(error, "code", error))}
    result["ms"] = round((time.perf_counter() - started) * 1000)
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode())


asyncio.run(main())

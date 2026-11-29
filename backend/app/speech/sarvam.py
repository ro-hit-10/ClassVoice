"""Sarvam AI: speech-to-text for Indian languages and code-mixed speech, and
text-to-speech for the read-back."""

import json
import logging

import httpx

from ..config import settings
from ..repo import AppError

log = logging.getLogger("classvoice.sarvam")

EXTENSIONS = {"audio/wav": "wav", "audio/x-wav": "wav", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a"}
TTS_LANGUAGES = {"bn-IN", "en-IN", "gu-IN", "hi-IN", "kn-IN", "ml-IN", "mr-IN", "od-IN", "pa-IN", "ta-IN", "te-IN"}


def _error(res: httpx.Response) -> AppError:
    try:
        message = res.json().get("error", {}).get("message") or res.text[:300]
    except ValueError:
        message = res.text[:300]
    log.warning("sarvam %s: %s", res.status_code, message)
    return AppError(429 if res.status_code == 429 else 502, "Voice service error, please try again", "voice_error")


async def _post(path: str, **kwargs) -> httpx.Response:
    """POST to Sarvam with one retry on timeouts and network errors; failures become a clear AppError."""
    timeout = httpx.Timeout(settings.sarvam_timeout_seconds, connect=10)
    last: Exception | None = None
    for attempt in range(2):
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await client.post(f"{settings.sarvam_base_url}{path}",
                                         headers={"api-subscription-key": settings.sarvam_api_key}, **kwargs)
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            last = exc
            log.warning("sarvam %s attempt %s failed: %s", path, attempt + 1, type(exc).__name__)
    raise AppError(503, "Voice service is slow right now, please try again", "voice_unavailable") from last


async def transcribe(audio: bytes, mime_type: str, language: str | None, keyterms: list[str]) -> dict:
    mime = (mime_type or "audio/wav").split(";")[0]
    data = {
        "model": settings.sarvam_stt_model,
        "mode": settings.sarvam_stt_mode,
        "language_code": language if language and language != "auto" else "unknown",
    }
    # Bias recognition towards this school's own vocabulary (its class and subject names).
    terms = [t for t in dict.fromkeys(keyterms) if t and len(t) <= 64][:50]
    if terms:
        data["keyterms"] = json.dumps(terms, ensure_ascii=False)
    res = await _post("/speech-to-text", data=data,
                      files={"file": (f"speech.{EXTENSIONS.get(mime, 'wav')}", audio, mime)})
    if res.status_code >= 400:
        raise _error(res)
    body = res.json()
    return {"transcript": (body.get("transcript") or "").strip(), "language": body.get("language_code") or language}


async def synthesize(text: str, language: str | None) -> dict:
    res = await _post("/text-to-speech", json={
        "text": text[:2500],
        "language_code": language if language in TTS_LANGUAGES else settings.default_language,
        "model": settings.sarvam_tts_model,
        "speaker": settings.sarvam_tts_speaker,
        "pace": settings.sarvam_tts_pace,
    })
    if res.status_code >= 400:
        raise _error(res)
    audios = res.json().get("audios") or []
    return {"audio": audios[0] if audios else None, "format": "wav"}

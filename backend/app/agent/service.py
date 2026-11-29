"""Runs one teacher turn through the LangGraph agent.

A new message either starts a turn or, when the graph is paused at
human_review waiting for the teacher's decision, resumes it."""

import logging
from datetime import datetime, timezone

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.types import Command

from .. import db, repo
from ..config import settings
from .tools import pending_list

log = logging.getLogger("classvoice.agent")
_graph = None


async def init_agent() -> None:
    """Creates the Postgres-backed memory and compiles the graph (only when a model key is set)."""
    global _graph
    checkpointer = AsyncPostgresSaver(db.pool)
    await checkpointer.setup()
    if settings.assistant_ready:
        from .graph import build_graph  # imported lazily: needs the model provider configured
        _graph = build_graph(checkpointer)
        log.info("agent ready: %s / %s", settings.llm_provider, settings.model_name)
    else:
        log.warning("agent disabled: GEMINI_API_KEY not set")


def _config(session_id: str) -> dict:
    return {"configurable": {"thread_id": session_id}, "recursion_limit": settings.agent_max_steps * 3}


async def handle_message(session_id: str, text: str, mode: str | None, language: str | None) -> dict:
    if _graph is None:
        raise repo.AppError(503, "Assistant key not set", "assistant_not_configured")

    config = _config(session_id)
    snapshot = await _graph.aget_state(config)
    waiting = bool(snapshot.interrupts)
    pending_before = [p["id"] for p in pending_list((snapshot.values or {}).get("pending"))]
    started = datetime.now(timezone.utc)

    if waiting:
        run_input = Command(resume={"text": text, "language": language, "mode": mode})
    else:
        run_input = {"messages": [HumanMessage(text)], "reply": None, "cards": None,
                     "language_hint": language, "mode": mode or "auto"}

    try:
        result = await _graph.ainvoke(run_input, config)
    except repo.AppError:
        raise
    except Exception as exc:  # provider errors, quota, timeouts
        log.exception("agent turn failed")
        raise repo.AppError(503, "Assistant is busy, please try again", "assistant_busy") from exc

    seen = len((snapshot.values or {}).get("messages", []))
    steps = [c["name"] for m in result["messages"][seen:] if m.type == "ai" for c in (m.tool_calls or [])]
    log.info("turn %s: %s -> %s", session_id[:8], text, " > ".join(steps))

    reply = result.get("reply") or {}
    if not reply:
        last = next((m for m in reversed(result["messages"]) if m.type == "ai"), None)
        reply = {"text": last.text if last else "", "language": language or settings.default_language}

    pending_now = [p["id"] for p in pending_list(result.get("pending"))]
    drafts = [d for d in await repo.get_drafts(pending_now) if d["status"] == "pending"]
    decided = [d for d in await repo.get_drafts([i for i in pending_before if i not in pending_now])
               if d["decided_at"] and d["decided_at"] >= started]
    committed = [repo.public_draft(d) for d in decided if d["status"] == "committed"]

    return {
        "reply": reply.get("text", ""),
        "language": reply.get("language") or settings.default_language,
        "drafts": [repo.public_draft(d) for d in drafts],
        "draft": repo.public_draft(drafts[-1]) if drafts else None,
        "committed": committed[-1] if committed else None,
        "committed_all": committed,
        "cancelled": any(d["status"] == "cancelled" for d in decided),
        "cards": result.get("cards") or [],
    }

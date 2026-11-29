"""The ClassVoice agent as a LangGraph state machine.

    START -> agent --(tool calls)--> tools --> agent ... --> (reply_to_teacher) --+
                                                                                 |
             END <-- no draft waiting ------------------------------------------+
             human_review <-- draft waiting: interrupt() until the teacher answers, then back to agent

Brain:   a LangChain chat model with tools bound (tool_choice="any": every step is a tool call,
         and the turn ends with reply_to_teacher).
Tools:   agent/tools.py.
Memory:  LangGraph Postgres checkpointer, one thread per teacher session.
Human in the loop: a waiting draft pauses the graph with interrupt(); nothing is saved
         until the teacher answers and the agent calls confirm_pending_draft.
"""

from datetime import datetime
from pathlib import Path
from typing import Annotated
from zoneinfo import ZoneInfo

from langchain.chat_models import init_chat_model
from langchain_core.messages import HumanMessage, SystemMessage, trim_messages
from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.prebuilt import ToolNode
from langgraph.types import interrupt

from .. import repo
from ..config import settings
from .tools import TOOLS, merge_cards, merge_pending, pending_list, today

PROMPT = (Path(__file__).parent / "prompts" / "system.md").read_text(encoding="utf-8")
LANGUAGE_NAMES = {"en-IN": "English", "hi-IN": "Hindi", "mr-IN": "Marathi"}
# Never put student names (or long lists) into the prompt; names stay on the server.
SUMMARY_SKIP = {"all_rolls", "entries", "absent_students", "name"}


def last_value(_old, new):
    """Reducer for keys several parallel tool calls may set in one step (last write wins)."""
    return new


class AgentState(MessagesState):
    pending: Annotated[list, merge_pending]  # drafts waiting for the teacher: [{"id", "type"}]
    reviewed: Annotated[bool, last_value]    # teacher has answered since the drafts were read back
    reply: Annotated[dict | None, last_value]  # this turn's spoken reply: {"text", "language"}
    cards: Annotated[list, merge_cards]      # documents / messages to show on screen this turn
    language_hint: str | None                # language detected by speech recognition, if any
    mode: str                                # screen mode chosen by the teacher


def build_model():
    kwargs = {"temperature": settings.llm_temperature, "max_retries": settings.llm_max_retries, "timeout": settings.llm_timeout_seconds}
    if settings.llm_provider == "google_genai":
        kwargs["google_api_key"] = settings.gemini_api_key
    model = init_chat_model(settings.model_name, model_provider=settings.llm_provider, **kwargs)
    return model.bind_tools(TOOLS, tool_choice="any")


async def system_prompt(state: AgentState) -> str:
    profile, classes = await repo.get_settings(), await repo.list_classes()
    waiting = [
        {"draft_id": str(d["id"]), "type": d["type"], **{k: v for k, v in d["summary"].items() if k not in SUMMARY_SKIP}}
        for d in await repo.get_drafts([p["id"] for p in pending_list(state.get("pending"))]) if d["status"] == "pending"
    ]
    hint = state.get("language_hint")
    now = datetime.now(ZoneInfo(settings.app_timezone))
    return PROMPT.format(
        teacher_name=profile.get("teacher_name") or "the teacher",
        school_name=profile.get("school_name") or "-",
        today=today(),
        weekday=now.strftime("%A"),
        classes=", ".join(f"{c['name']} ({c['student_count']} students)" for c in classes) or "none yet",
        languages=", ".join(f"{code} ({LANGUAGE_NAMES.get(code, code)})" for code in settings.languages),
        language_hint=f"{hint} ({LANGUAGE_NAMES.get(hint, hint)})" if hint else "not available",
        mode=state.get("mode") or "auto",
        current_term=profile.get("current_term") or "Term 1",
        pending=waiting or "none",
    )


def build_graph(checkpointer):
    model = build_model()

    async def agent(state: AgentState):
        history = trim_messages(
            state["messages"], strategy="last", token_counter=len,
            max_tokens=settings.agent_history_messages, start_on="human", allow_partial=False,
        )
        response = await model.ainvoke([SystemMessage(await system_prompt(state)), *history])
        return {"messages": [response]}

    async def human_review(state: AgentState, config: RunnableConfig):
        # Pause until the teacher answers the read-back (voice, typing or the Confirm button).
        waiting = pending_list(state.get("pending"))
        answer = interrupt({"draft_ids": [p["id"] for p in waiting]})
        # Drafts confirmed or discarded by tap in the meantime are no longer waiting.
        live = {str(d["id"]) for d in await repo.get_drafts([p["id"] for p in waiting]) if d["status"] == "pending"}
        still_waiting = [p for p in waiting if p["id"] in live]
        return {
            "messages": [HumanMessage(answer["text"])],
            "pending": still_waiting,
            "reviewed": bool(still_waiting),
            "reply": None,
            "cards": None,
            "language_hint": answer.get("language"),
            "mode": answer.get("mode") or "auto",
        }

    def after_agent(state: AgentState):
        return "tools" if state["messages"][-1].tool_calls else "finish"

    def after_tools(state: AgentState):
        return "finish" if state.get("reply") else "agent"

    def finish(state: AgentState):
        return {}

    def after_finish(state: AgentState):
        return "human_review" if pending_list(state.get("pending")) else END

    g = StateGraph(AgentState)
    g.add_node("agent", agent)
    g.add_node("tools", ToolNode(TOOLS))
    g.add_node("finish", finish)
    g.add_node("human_review", human_review)
    g.add_edge(START, "agent")
    g.add_conditional_edges("agent", after_agent, {"tools": "tools", "finish": "finish"})
    g.add_conditional_edges("tools", after_tools, {"agent": "agent", "finish": "finish"})
    g.add_conditional_edges("finish", after_finish, {"human_review": "human_review", END: END})
    g.add_edge("human_review", "agent")
    return g.compile(checkpointer=checkpointer)

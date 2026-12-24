from __future__ import annotations

import asyncio
import time
import traceback
import unicodedata
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any

from .erp_client import ErpResponseError, SessionLeaseLost

CAPABILITY = "cnc_sawn_signal_observation_v1"
CLAIM_STALE_CODE = "CNC_SAWN_SIGNAL_CLAIM_STALE"
THUMBS_UP = "\U0001F44D"
DEFAULT_REACTIONS: frozenset[str] = frozenset({THUMBS_UP})
MAX_AUTHOR_PAGES = 5
AUTHOR_PAGE_LIMIT = 100
MAX_CLAIM_MESSAGES = 100


def _telethon_api() -> SimpleNamespace:
    """Import Telethon lazily so pure helpers work without it (and tests can patch this)."""
    from telethon.errors import FloodWaitError, RPCError
    from telethon.tl.functions.messages import GetMessageReactionsListRequest
    from telethon.tl.types import ReactionEmoji

    return SimpleNamespace(
        FloodWaitError=FloodWaitError,
        RPCError=RPCError,
        GetMessageReactionsListRequest=GetMessageReactionsListRequest,
        ReactionEmoji=ReactionEmoji,
    )


def canonical_reaction(value: str) -> str:
    """Same canonical form as the backend: no variation selectors, NFC (Telegram sends «❤», pickers «❤️»)."""
    return unicodedata.normalize("NFC", value.replace("\uFE0E", "").replace("\uFE0F", ""))


def reaction_set(claim: dict[str, Any] | None) -> frozenset[str]:
    """Reactions that mean «Распилено» for this claim; an older backend sends none → 👍."""
    values = (claim or {}).get("reactions")
    if not isinstance(values, list):
        return DEFAULT_REACTIONS
    result = frozenset(canonical_reaction(value) for value in values if isinstance(value, str) and value)
    return result or DEFAULT_REACTIONS


def _emoticon(reaction: Any) -> str | None:
    value = getattr(reaction, "emoticon", None)
    return canonical_reaction(value) if isinstance(value, str) else None


def matching_results(message: Any, reactions: frozenset[str] = DEFAULT_REACTIONS) -> list[Any]:
    """Reaction counters of the message whose emoji is in the set (premium/custom reactions have no emoticon)."""
    container = getattr(message, "reactions", None)
    if container is None:
        return []
    return [
        item for item in getattr(container, "results", None) or []
        if _emoticon(getattr(item, "reaction", None)) in reactions and int(getattr(item, "count", 0) or 0) > 0
    ]


def thumbs_count(message: Any, reactions: frozenset[str] = DEFAULT_REACTIONS) -> int:
    """Number of reactions from the set (the report field keeps its historical name)."""
    return sum(max(int(getattr(item, "count", 0) or 0), 0) for item in matching_results(message, reactions))


def standing_reactions(message: Any, reactions: frozenset[str] = DEFAULT_REACTIONS) -> list[str]:
    """Reactions of the set standing on the message, without repeats."""
    values = (_emoticon(getattr(item, "reaction", None)) for item in matching_results(message, reactions))
    return list(dict.fromkeys(value for value in values if value))


def can_see_list(message: Any) -> bool | None:
    reactions = getattr(message, "reactions", None)
    if reactions is None:
        return None
    value = getattr(reactions, "can_see_list", None)
    return None if value is None else bool(value)


def peer_identity(peer: Any) -> tuple[str, str] | None:
    """Map a Telethon Peer* object to (peerType, digits-only id)."""
    for name, kind, attr in (
        ("PeerUser", "user", "user_id"),
        ("PeerChannel", "channel", "channel_id"),
        ("PeerChat", "chat", "chat_id"),
    ):
        if type(peer).__name__ == name:
            value = getattr(peer, attr, None)
            if value is None:
                return None
            digits = str(abs(int(value)))
            return kind, digits
    return None


def display_name(entity: Any) -> str | None:
    if entity is None:
        return None
    title = getattr(entity, "title", None)
    if title:
        return str(title)[:200]
    parts = [getattr(entity, "first_name", None), getattr(entity, "last_name", None)]
    name = " ".join(str(part) for part in parts if part).strip()
    if name:
        return name[:200]
    username = getattr(entity, "username", None)
    return str(username)[:200] if username else None


def username_of(entity: Any) -> str | None:
    value = getattr(entity, "username", None) if entity is not None else None
    return str(value) if value else None


def iso_utc(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def build_message_report(
    message_id: int,
    message: Any,
    *,
    authors: dict[str, Any] | None = None,
    read_error: str | None = None,
    reactions: frozenset[str] = DEFAULT_REACTIONS,
    details: bool = False,
) -> dict[str, Any]:
    if read_error:
        return {
            "messageId": message_id,
            "present": True,
            "thumbsCount": 0,
            "canSeeList": None,
            "authors": None,
            "readError": read_error[:64],
        }
    if message is None:
        return {
            "messageId": message_id,
            "present": False,
            "thumbsCount": 0,
            "canSeeList": None,
            "authors": None,
            "readError": None,
        }
    report = {
        "messageId": message_id,
        "present": True,
        "thumbsCount": thumbs_count(message, reactions),
        "canSeeList": can_see_list(message),
        "authors": authors,
        "readError": None,
    }
    standing = standing_reactions(message, reactions) if details else []
    if standing:
        report["reactions"] = standing
    return report


def authors_needed(
    message: Any, last_thumbs_count: int, authors_due: bool, reactions: frozenset[str] = DEFAULT_REACTIONS,
) -> bool:
    count = thumbs_count(message, reactions)
    return count > 0 and (bool(authors_due) or count != last_thumbs_count)


async def fetch_authors(
    client: Any,
    entity: Any,
    message_id: int,
    *,
    max_pages: int = MAX_AUTHOR_PAGES,
    page_limit: int = AUTHOR_PAGE_LIMIT,
    deadline: float | None = None,
    reactions: frozenset[str] = DEFAULT_REACTIONS,
    observed: list[Any] | None = None,
    details: bool = False,
) -> dict[str, Any]:
    """Who reacted with a reaction of the set. One reaction of the set on the message → that reaction is asked for
    (as Telegram reported it); several → all reactions are listed and filtered. One entry per peer, earliest date.
    `details` adds which reactions of the set each peer left."""
    api = _telethon_api()
    by_peer: dict[tuple[str, str], dict[str, Any]] = {}
    offset: str | None = None
    if observed is not None and len(observed) == 1:
        requested = getattr(observed[0], "reaction", None)
    elif observed is None and len(reactions) == 1:
        requested = api.ReactionEmoji(emoticon=next(iter(reactions)))
    else:
        requested = None

    requested_emoji = _emoticon(requested)

    def collected() -> list[dict[str, Any]]:
        return list(by_peer.values())

    for _ in range(max_pages):
        if deadline is not None and time.monotonic() >= deadline:
            return {"state": "partial", "reactors": collected()}
        try:
            result = await client(api.GetMessageReactionsListRequest(
                peer=entity,
                id=message_id,
                reaction=requested,
                limit=page_limit,
                offset=offset,
            ))
        except api.FloodWaitError:
            return {"state": "partial", "reactors": collected()}
        except api.RPCError:
            if by_peer:
                return {"state": "partial", "reactors": collected()}
            return {"state": "unavailable", "reactors": []}
        lookup: dict[tuple[str, str], Any] = {}
        for user in getattr(result, "users", None) or []:
            lookup[("user", str(abs(int(user.id))))] = user
        for chat in getattr(result, "chats", None) or []:
            kind = "channel" if type(chat).__name__ in {"Channel", "ChannelForbidden"} else "chat"
            lookup[(kind, str(abs(int(chat.id))))] = chat
        for item in getattr(result, "reactions", None) or []:
            emoji = requested_emoji if requested is not None else _emoticon(getattr(item, "reaction", None))
            if requested is None and emoji not in reactions:
                continue
            identity = peer_identity(getattr(item, "peer_id", None))
            if identity is None:
                continue
            reacted_at = iso_utc(getattr(item, "date", None))
            known = by_peer.get(identity)
            if known is not None:
                if reacted_at and (known["reactedAt"] is None or reacted_at < known["reactedAt"]):
                    known["reactedAt"] = reacted_at
                if details and emoji and emoji not in known.setdefault("reactions", []):
                    known["reactions"].append(emoji)
                continue
            source = lookup.get(identity)
            by_peer[identity] = {
                "peerType": identity[0],
                "peerId": identity[1],
                "displayName": display_name(source),
                "username": username_of(source),
                "reactedAt": reacted_at,
            }
            if details and emoji:
                by_peer[identity]["reactions"] = [emoji]
        offset = getattr(result, "next_offset", None)
        if not offset:
            return {"state": "complete", "reactors": collected()}
    return {"state": "partial", "reactors": collected()}


def _is_flood_wait(exc: BaseException) -> bool:
    try:
        return isinstance(exc, _telethon_api().FloodWaitError)
    except ImportError:
        return type(exc).__name__ == "FloodWaitError"


def _is_claim_stale(exc: ErpResponseError) -> bool:
    response = exc.response
    return response.status_code == 409 and CLAIM_STALE_CODE in (getattr(response, "text", "") or "")


def without_reaction_details(payload: dict[str, Any]) -> dict[str, Any]:
    """The same report in the form an older backend accepts."""
    messages = []
    for message in payload["messages"]:
        plain = {key: value for key, value in message.items() if key != "reactions"}
        if plain.get("authors"):
            plain["authors"] = {**plain["authors"], "reactors": [
                {key: value for key, value in reactor.items() if key != "reactions"}
                for reactor in plain["authors"]["reactors"]
            ]}
        messages.append(plain)
    return {**payload, "messages": messages}


async def _send_report(erp: Any, payload: dict[str, Any]) -> None:
    try:
        await erp.report_sawn_signals(payload)
    except ErpResponseError as exc:
        plain = without_reaction_details(payload)
        if exc.response.status_code != 400 or plain == payload:
            raise
        # The backend was rolled back between the claim and the report: its strict schema rejects the new fields.
        print("sawn signals: report rejected (400); retrying once without reaction details", flush=True)
        await erp.report_sawn_signals(plain)


def _error_code(exc: BaseException) -> str:
    if _is_flood_wait(exc):
        return "FLOOD_WAIT"
    try:
        if isinstance(exc, _telethon_api().RPCError):
            return "RPC_ERROR"
    except ImportError:
        pass
    return "READ_ERROR"


async def run_sawn_signal_cycle(
    erp: Any,
    client: Any,
    entity: Any,
    *,
    time_budget_seconds: float,
) -> int:
    """One claim -> read -> report pass. Returns the number of messages reported."""
    claim_response = await erp.claim_sawn_signals()
    if claim_response.get("capability") != CAPABILITY:
        raise RuntimeError(f"backend does not expose {CAPABILITY}")
    claim = claim_response.get("claim")
    if not claim:
        return 0
    reactions = reaction_set(claim)
    details = claim.get("reactionDetails") is True
    started = time.monotonic()
    deadline = started + time_budget_seconds

    items: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for item in claim.get("messages") or []:
        message_id = int(item["messageId"])
        if message_id in seen_ids:
            continue
        seen_ids.add(message_id)
        items.append({
            "messageId": message_id,
            "lastThumbsCount": int(item.get("lastThumbsCount") or 0),
            "authorsDue": bool(item.get("authorsDue")),
        })
    items = items[:MAX_CLAIM_MESSAGES]
    if not items:
        return 0

    try:
        fetched = await client.get_messages(entity, ids=[item["messageId"] for item in items])
    except Exception as exc:
        if _is_flood_wait(exc):
            print("sawn signals: FloodWait on get_messages; claim left to expire", flush=True)
            return 0
        raise
    if not isinstance(fetched, (list, tuple)):
        fetched = [fetched]
    fetched = list(fetched)
    bad_response = len(fetched) != len(items)

    reports: list[dict[str, Any]] = []
    for index, item in enumerate(items):
        message_id = item["messageId"]
        if bad_response:
            reports.append(build_message_report(message_id, None, read_error="BAD_RESPONSE", reactions=reactions))
            continue
        message = fetched[index]
        try:
            authors: dict[str, Any] | None = None
            if message is not None and authors_needed(message, item["lastThumbsCount"], item["authorsDue"], reactions):
                if can_see_list(message) is False:
                    authors = {"state": "unavailable", "reactors": []}
                elif time.monotonic() >= deadline:
                    authors = {"state": "partial", "reactors": []}
                else:
                    authors = await fetch_authors(
                        client, entity, message_id, deadline=deadline, reactions=reactions,
                        observed=matching_results(message, reactions), details=details,
                    )
            reports.append(build_message_report(message_id, message, authors=authors, reactions=reactions, details=details))
        except Exception as exc:
            print(f"sawn signals: message {message_id} read failed: {exc}", flush=True)
            reports.append(build_message_report(message_id, None, read_error=_error_code(exc), reactions=reactions))

    payload = {
        "claimId": claim["claimId"],
        "claimToken": claim["claimToken"],
        "observedAt": iso_utc(datetime.now(timezone.utc)),
        "messages": reports,
    }
    try:
        await _send_report(erp, payload)
    except ErpResponseError as exc:
        if _is_claim_stale(exc):
            print("sawn signals: claim is stale; continuing next cycle", flush=True)
            return 0
        raise
    return len(reports)


async def poll_sawn_signals(
    erp: Any,
    client: Any,
    entity: Any,
    stop_event: asyncio.Event,
    *,
    interval_seconds: float,
    time_budget_seconds: float,
    fatal_event: asyncio.Event | None = None,
) -> None:
    while not stop_event.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval_seconds)
        except asyncio.TimeoutError:
            pass
        if stop_event.is_set():
            break
        try:
            await run_sawn_signal_cycle(erp, client, entity, time_budget_seconds=time_budget_seconds)
        except SessionLeaseLost:
            if fatal_event is not None:
                fatal_event.set()
            stop_event.set()
            return
        except Exception as exc:
            print(f"sawn signal polling failed: {exc}", flush=True)
            traceback.print_exception(exc)

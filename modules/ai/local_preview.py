"""Parse explicit equal-split descriptions without an external provider."""

from __future__ import annotations

import re
from decimal import Decimal

from modules.ai.models import ParsedExpense
from modules.expense.models import SplitType
from shared.errors import UnprocessableError

_CURRENCY = {"$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR"}
_EXPENSE = re.compile(
    r"(?P<payer>.+?)\s+paid\s+(?P<symbol>[$€£¥₹])?\s*"
    r"(?P<amount>(?:[0-9]{1,3}(?:,[0-9]{3}){1,4}|[0-9]{1,15})(?:\.[0-9]{1,4})?)"
    r"(?:\s+(?P<currency>USD|EUR|GBP|JPY|INR))?\s+for\s+(?P<description>.+?)"
    r"(?:\s+with\s+(?P<with>.+?)(?:,\s*split equally)?"
    r"|,?\s+split equally (?:between|among)\s+(?P<between>.+?))[.!]?",
    re.IGNORECASE,
)


def parse_equal_expense(text: str, actor: str | None, currency: str) -> ParsedExpense:
    match = _EXPENSE.fullmatch(text.strip())
    if not match:
        raise UnprocessableError(
            'Try "I paid 30 for dinner with Alex, split equally". '
            "Use the manual form for exact amounts, percentages, or shares."
        )

    symbol = match["symbol"]
    code = match["currency"]
    if (symbol and _CURRENCY[symbol] != currency) or (code and code.upper() != currency):
        raise UnprocessableError(
            f"Use the group's currency ({currency}) in the expense description."
        )

    def resolve_speaker(name: str) -> str:
        name = name.strip()
        if name.casefold() in {"i", "me", "myself"}:
            if actor is None:
                raise UnprocessableError("Enter the payer and participants by name.")
            return actor
        return name

    payer = resolve_speaker(match["payer"])
    people = match["with"] or match["between"]
    names = re.split(r"\s*,\s*(?:and\s+)?|\s+and\s+", people, flags=re.IGNORECASE)
    participants = [resolve_speaker(name) for name in names]
    if match["with"] and payer.casefold() not in {name.casefold() for name in participants}:
        participants.insert(0, payer)

    return ParsedExpense(
        amount=Decimal(match["amount"].replace(",", "")),
        description=match["description"].strip(),
        paid_by_name=payer,
        participant_names=participants,
        split_type=SplitType.EQUAL,
    )

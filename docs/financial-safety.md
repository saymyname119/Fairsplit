# Financial safety

Run `alembic upgrade head` before starting the updated API. Revision 0003 adds
versioned group state, the immutable journal, settlement retry keys, notification
jobs and delivered in-app notifications. Existing pair balances become explicit
opening-balance journal postings; historical transactions are not reconstructed.

## Money and journal

Each journal row contains equal and opposite account legs. `GET
/groups/{id}/journal` exposes both signed postings. Expenses append postings;
edits and deletions append compensating balance adjustments. Settlements and
reversals append postings too. PostgreSQL triggers reject updates, deletes and
truncation of journal and settlement records. Pair balances are a mutable read
projection and can be rebuilt from active expense splits and signed settlements.
Money uses Decimal and NUMERIC(19,4). Expense amounts and explicit split values
must fit the storage precision. Equal, percentage and weighted allocation use
integer units of 0.0001. The largest fractional remainders receive one unit each.
Amount-only edits reapply the stored split rule. Exact splits use the current
stored amounts as weights, so repeated rescaling can lose precision. Without an
explicit participant order, edits use sorted user IDs for deterministic ties.

Heap-based greedy matching takes O(N log N) after scanning the bilateral balances.
If the original nonzero bilateral debts need fewer payments, the service returns
that original plan instead, reversing payment direction for negative balances.
The selected plan preserves net balances and never has more payments than the
original bilateral debts, but does not guarantee the globally minimum number.
Payments from its plan may connect users without a direct bilateral expense.

## Confirmation and retries

All expense routes, settlements, reversals and recalculations lock a stable
`ledger_state` row before changing financial data. This serializes writes within
a group, including the first expense when no pair rows exist, while allowing
unrelated groups to proceed independently. Pair locks follow deterministic order.

`GET /groups/{id}/balances/simplified` returns `version`. Send that captured value
as `expected_version` plus a unique `idempotency_key` to `POST /groups/{id}/settle`.
Both fields are required. Stale confirmations return 409. Retry the exact payment
with the same key: it returns the existing record even after the version changes.
Reusing a key for different payment details returns 409. The browser retains its
key after a failed request and disables the confirm button while saving.

`GET /groups/{id}/settlements` lists history. `POST
/groups/{id}/settlements/{settlement_id}/reverse` accepts the same version and key
fields. A reversal adds a negative settlement linked to its original, restores
the debt and can happen only once. The payer, recipient or a group admin may
record or reverse a payment. All financial endpoints require group membership.
FastAPI's function-scoped session commits after the handler finishes and before
the response is sent. A failed commit cannot return a successful settlement.

## Cache and notification recovery

Balance cache keys include the committed group version. A balance read checks
the version, then tries Redis without holding a group write lock. On a miss
or invalid payload, a single SQL statement reads the balances. A second version
check prevents caching the snapshot under the wrong version if a writer committed
in between. An older cache fill remains isolated under its own version key.
Old versions expire through the configured TTL. Settlement confirmation still
locks the group and checks the current version.

Financial notification jobs are committed atomically with ledger changes. The
API starts an asynchronous worker which claims batches with `FOR UPDATE SKIP
LOCKED`. Delivery writes an in-app notification and acknowledges its job in the
same database transaction. A crash before commit rolls back both, allowing
another worker to retry without duplicate delivery. Failed jobs use capped
exponential backoff. Pending jobs survive API restarts. This queue delivers
in-app notifications; it does not claim guaranteed external email delivery.
`GET /groups/{id}/notifications` returns the current member's notifications.

## Verification

Run `pytest tests/unit` and `npm run build` in frontend. Real PostgreSQL tests:

```powershell
$env:FAIRSPLIT_TEST_DATABASE_URL = "postgresql+asyncpg://user:password@localhost/test_db"
pytest tests/integration/test_financial_safety.py
```

Use a disposable database migrated through 0003. Tests cover parallel duplicate
requests, stale confirmations, mismatched retry payloads, concurrent first
expenses, indirect settlements, reversal replay, immutable journal enforcement,
expense edit/delete invariants and recovery after a worker crash. They create
unique groups and retain audit records because the database forbids deletion.

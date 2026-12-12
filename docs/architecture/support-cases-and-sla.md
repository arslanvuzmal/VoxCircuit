# Support Cases and SLA

State: **implemented** at the domain and API layer, with unit, integration and security tests. A dashboard UI is planned. Database delivery uses the additive migration `20261211100000_add_support_cases_and_sla`.

## What it adds

Conversations that need follow-up become **support cases**: owned, prioritised, routed to a queue, and tracked against SLA targets until resolved.

| Capability              | Module                          | Notes                                                                                                                          |
| ----------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Business-hours calendar | `lib/support/business-hours.ts` | IANA time zones via `Intl`, DST-safe, weekly windows, holidays                                                                 |
| SLA targets and clocks  | `lib/support/sla.ts`            | First response and resolution; at-risk threshold; pause while waiting on the customer                                          |
| Lifecycle               | `lib/support/lifecycle.ts`      | Allowed transitions, pause/resume extension, reopen with a fresh resolution target                                             |
| Triage                  | `lib/support/triage.ts`         | Priority from urgency, sentiment, keywords and customer tier, with reasons; skill-based queue routing; least-loaded assignment |
| Metrics                 | `lib/support/metrics.ts`        | SLA compliance, median response and resolution time, reopen rate, CSAT, backlog                                                |
| Service                 | `lib/support/service.ts`        | Tenant-scoped persistence, audit log, compare-and-set updates, breach sweep                                                    |

## Boundaries

- The workspace always comes from the session (`requireWorkspaceAccess`). Case, conversation, contact and assignee IDs from the client are re-checked against that workspace before use.
- Status changes use compare-and-set on the status that was read; a concurrent change returns `409 CONFLICT` instead of overwriting.
- Assignees must be `OWNER`, `ADMIN` or `OPERATOR` members of the workspace. `"auto"` picks the least-loaded agent.
- Only a `PUBLIC` note (a reply to the customer) stops the first-response clock. Internal notes never do.
- CSAT is accepted once per case, only after it is resolved or closed, as an integer from 1 to 5 (also enforced by a database check constraint).
- Cases without an active SLA policy have no due dates and are never marked as breached.

## Permissions

| Permission          | Roles                  | Allows                                             |
| ------------------- | ---------------------- | -------------------------------------------------- |
| `cases:view`        | all roles              | List and read cases, queues, SLA policies          |
| `cases:manage`      | OWNER, ADMIN, OPERATOR | Create, transition, assign, add notes, record CSAT |
| `support:configure` | OWNER, ADMIN           | Create queues and SLA policies                     |
| `analytics:view`    | existing               | Support metrics                                    |

## API

| Method       | Route                             | Purpose                                                                                                |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET`        | `/api/support/cases`              | List cases; filters `status`, `priority`, `queueId`, `assigneeId`, `open=true`                         |
| `POST`       | `/api/support/cases`              | Create from `subject` or from `conversationId` (triage and routing applied)                            |
| `GET`        | `/api/support/cases/:id`          | Case, notes and live SLA state                                                                         |
| `PATCH`      | `/api/support/cases/:id`          | `{action: "transition", status}`, `{action: "assign", assigneeId}`, `{action: "csat", score, comment}` |
| `POST`       | `/api/support/cases/:id/notes`    | `{body, visibility: "INTERNAL" \| "PUBLIC"}`                                                           |
| `GET`/`POST` | `/api/support/queues`             | Queues with skills; one default queue                                                                  |
| `GET`/`POST` | `/api/support/sla-policies`       | Activating a policy deactivates the previous one for that priority                                     |
| `GET`        | `/api/support/metrics?days=30`    | Support metrics for the window plus the current backlog                                                |
| `POST`       | `/api/internal/support/sla-sweep` | Worker route, `Authorization: Bearer $INTERNAL_API_SECRET`                                             |

## SLA sweep

Schedule the sweep every few minutes. For each open case it records a first-response breach once, and a resolution breach once (paused cases are skipped). A resolution breach raises the priority by one level and creates an `SLA_BREACH` notification. Each breach is written with a compare-and-set on its timestamp, so overlapping sweeps cannot double-record or double-escalate.

## Example SLA policy

```json
{
  "name": "High priority, office hours",
  "priority": "HIGH",
  "firstResponseMinutes": 60,
  "resolutionMinutes": 480,
  "atRiskPercent": 80,
  "timeZone": "Europe/Budapest",
  "businessHours": {
    "1": [{ "start": "09:00", "end": "17:00" }],
    "2": [{ "start": "09:00", "end": "17:00" }],
    "3": [{ "start": "09:00", "end": "17:00" }],
    "4": [{ "start": "09:00", "end": "17:00" }],
    "5": [{ "start": "09:00", "end": "17:00" }]
  },
  "holidays": ["2026-12-24", "2026-12-25", "2026-12-26"]
}
```

A case opened on Friday at 10:00 Budapest time gets a first-response target of 11:00 the same day and a resolution target of Monday 10:00.

# Capabilities and Maturity

| State               | Meaning                                                        |
| ------------------- | -------------------------------------------------------------- |
| Implemented         | Repository code and tests support the capability.              |
| Configured          | Required settings are present; this is not a provider proof.   |
| Verified            | A safe, recorded test proved the target environment behavior.  |
| Simulated           | The public demo uses deterministic provider-normalized events. |
| Activation-required | Customer/provider resources are required before use.           |
| Planned             | Documented direction, not current product behavior.            |

Implemented foundations include canonical conversations, tenant-scoped CRM state, appointments, leads/opportunities, tasks, follow-ups, handoffs, campaign controls, Telnyx and ElevenLabs boundaries, simulation mode, and supervised improvement gates.

Support operations are implemented at the API and domain layer: support cases created from conversations, priority triage, skill-based queues, assignment, internal notes and customer replies, business-hours SLA policies with breach sweeps and escalation, CSAT recording, and support metrics. See [Support cases and SLA](../architecture/support-cases-and-sla.md). A dashboard UI for cases is planned; the public demo does not show cases.

Email/form adapters, automated CSAT survey delivery, published QA scorecards, and external helpdesk adapters are planned. They are not represented as active integrations or public-demo capabilities.

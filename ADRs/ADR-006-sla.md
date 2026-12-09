# ADR-006 — SLA hours per priority (D-06)

- **Decision:** D-06 (DECISIONS.md, 7 Dec 2026). **Status:** CHOSEN DEFAULTS — review after first 3 real clients.
- **Context:** no client or staff interview sits behind any number below; the agency's real working hours were never recorded. The hours are defaults, not measurements (see DECISIONS.md §11 W4).
- **Decision:**

| Priority | Response + resolution target | Clock | Examples |
|---|---|---|---|
| P1 — Critical | **4 hours** | Calendar hours | Cross-client data leak, payment wrongly marked paid, integration down mid-campaign, WhatsApp down |
| P2 — High | **24 hours** | Business hours | Report numbers wrong, approval stuck, invoice wrong, sync failed for one client |
| P3 — Normal | **72 hours** | Business hours | Feature question, minor report fix, onboarding delay, template change |
| P4 — Low | **5 business days** | Business hours | Cosmetic fix, copy change, training question, nice-to-have |

- **Clock rules (decided, not left open):** business hours = 09:00–19:00 IST, Monday–Saturday. P2–P4 clocks run only inside business hours. P1 runs on calendar hours — meaningful only once the on-call rota (D-05) exists; until the rota is named, a P1 raised outside business hours is acknowledged by the next business hour and the gap is logged as a known limitation, not hidden. The clock starts at ticket creation, not at first read. It NEVER resets on reassignment. It pauses only when waiting on the client AND the client has been notified (with what is needed). There is NO manual SLA reset — ever. Breach triggers an alert + auto-escalation to Admin, then Super Admin. One stated timezone per client for all date logic (F-143) — SLA, due dates, and "overdue" flags are computed in the client's stated timezone, stored on the client record, not in server/IST time. SLA is shown to the client on their ticket (priority + target + status), in plain language. A breaching ticket sits on the Admin's first screen.
- **Alternatives rejected:** a single SLA for all tickets (the FULL-AUDIT stopgap — this decision IS the definition, so the stopgap is retired); P1 1h (unachievable without a 24×7 rota that does not exist — claiming it would be fiction); P1 8h (a cross-client leak or dead WhatsApp mid-campaign cannot wait a working day).
- **Implementation:** `packages/shared/src/index.ts` (`SLA_HOURS`); `packages/db/prisma/schema.prisma` (`Ticket` — `slaDueAt`, `slaBreached`, `slaPausedAt`, `slaPauseReason`); `PLAN.md` Step 5.
- **What would change it:** the first 3 real clients' ticket history — if P2s routinely breach at 24h because clients reply slowly, the pause rule (not the number) is revisited first; if P1s are met comfortably, P1 tightens to 2h once the on-call rota is proven. The business-hours definition is the first thing the review revisits, against the agency's actual hours.
- **Verification:** Unverified (chosen defaults; no interview or ticket history behind them). **Related failures:** F-142, F-143, F-35.

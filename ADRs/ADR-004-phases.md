# ADR-004 — Phase renumbering: 8 clean phases (D-04)

- **Decision:** D-04 (DECISIONS.md, 7 Dec 2026). **Status:** ADOPTED. Closes F-167.
- **Context:** the old numbering had two different phases both called "Phase 3" (Real build vs Polish, plus "Phase 3b"). The founder could approve the wrong phase.
- **Decision:** renumber cleanly, in chronological order:

| New | Name | Status | Old name |
|---|---|---|---|
| Phase 1 | Research | DONE (7 Dec 2026) | Phase 1 |
| Phase 2 | Audit + Prototype | DONE (7 Dec 2026) | Phase 2 |
| Phase 3 | Polish (UX / motion / de-AI / integrations / onboarding) | DONE (7 Dec 2026) | "Phase 3 — Polish" (second Phase 3) |
| Phase 4 | Full Audit (Guardian + Devil's Advocate, STRICT) | DONE (7 Dec 2026) | — (was unnumbered) |
| Phase 5 | Real Build | NOT STARTED | Old "Phase 3 — Real build" |
| Phase 6 | Platform Verification (parallel with Phase 5, from Week 1) | NOT STARTED | Old "Phase 4 — Platform verification" |
| Phase 7 | Testing (dummy → 2–3 real clients) | NOT STARTED | Old "Phase 5 — Internal testing" |
| Phase 8 | Internal Launch | NOT STARTED | Old "Phase 6 — Internal launch" |

- **Rules:** the "Phase 3b" label is retired as a phase name (its work is Phase 3, second batch). Phase numbers are never re-used for different work; clean integers only. Durations and exit gates are NOT invented — each phase gets them written at its start, from the actual plan at that time. The one exit gate fixed now: **Phase 5 does not onboard a real client, and Phase 7 does not start real-client testing, until RBAC + tenant-isolation tests pass on every release.**
- **Counts:** the registry is the single source of truth for failure counts (186 IDs = 176 distinct as of 7 Dec 2026). PLAN.md points at the registry instead of carrying its own count (F-170).
- **Note:** this differs from the FULL-AUDIT's suggested 7-phase renumbering (superseded — it left the audit itself unnumbered).
- **Implementation:** `PLAN.md` (phases renumbered, mapping table included); this repo is Phase 5.
- **What would change it:** nothing short of a new phase being inserted — recorded here with a new mapping table.
- **Verification:** Unverified (process decision). **Related failures:** F-167, F-170.

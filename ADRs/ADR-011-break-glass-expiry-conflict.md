# ADR-011 — CONFLICT: break-glass auto-expiry 24h (D-01) vs 4h (O-2) — D-01 governs

- **Status:** CONFLICT RECORDED — NOT silently resolved. D-01 is canonical. The 4h value needs a written reconciliation.
- **Date recorded:** 7 December 2026 (foundation pass).

## 1. The two values (both from the research folder, quoted exactly)

| Source | Auto-expiry | Post-use review | Decided | Note in the source |
|---|---|---|---|---|
| **DECISIONS.md D-01** (7 Dec 2026) | **24 hours** | **within 72 hours** | Muse (DECISIONS agent) | "Time-limited: 24 hours, auto-expiry. The grant dies on its own." "Post-use review within 72 hours." |
| **O-2** — FAILURE-REGISTRY.md F-124 / PREVENTION.md F-124 / REGISTRY-CLEANUP.md §8 (7 Dec 2026, Prevention + Cleanup pass) | **4 hours maximum** | **within 48 hours** | Muse (Prevention + Cleanup pass) | "auto-expiry 4 hours maximum with auto-revoke" / "post-use review by the founder (or the named successor if the founder is incapacitated) within 48 hours, recorded." |

## 2. Why the conflict exists

O-2 was decided BEFORE DECISIONS.md existed. Its own text says so: "No DECISIONS.md existed when this was decided — when one is created, record this decision there verbatim and confirm no conflict (alignment check owed)." When DECISIONS.md was created the same day, D-01 did NOT record O-2 verbatim — it set 24h / 72h instead of 4h / 48h, and did not note the difference. The alignment check O-2 itself called for was never performed. This ADR performs it, late, in writing.

## 3. Which value governs (and why)

**D-01 governs: 24h auto-expiry, 72h post-use review.**

- DECISIONS.md is the standing authority for all choices (the foundation task states this, and DECISIONS.md itself states: "These decisions are the standing record. A decision changes only by a written amendment here... never by a silent edit in code or in another file.").
- D-01 is the later, more complete decision: it considered three alternatives in writing (including the "wait" option and the standing-second-Super-Admin option), named the repeat-use tripwire, and listed what break-glass can never do. O-2 is a shorter record from the cleanup pass.
- D-01's "What would change it" section ANTICIPATES this exact question: "a security review finding that the second-approver pool is too small to be meaningful at this team size — then the grant window shortens (24h → 4h) rather than the approver being dropped." The 4h value is therefore already named in D-01 as the *shortened* window under a specific trigger — not as the default. Adopting 4h now, without that trigger having fired, would be silently picking the stricter value without the reason D-01 requires.

## 4. What is NOT decided by this ADR

- **Whether 24h is right.** The 24h window is longer than O-2's 4h, which means a misused grant lives up to 6× longer. That is a real risk difference, not a clerical one. This ADR does NOT claim 24h is safer — it claims 24h is the *governing* value because D-01 is the authority. The safety question is open and is exactly what the reconciliation below must answer.
- **The 48h vs 72h review window.** Same conflict, same ruling: 72h governs (D-01). The 48h value is recorded here alongside the 4h value so neither is lost.

## 5. What the code does (so the conflict cannot be silently resolved in code)

- `packages/shared/src/index.ts` (`BREAK_GLASS`): `maxHours: 24`, `postUseReviewHours: 72`, with a comment pointing at this ADR.
- `apps/api/src/auth/break-glass.service.ts`: reads `BREAK_GLASS_MAX_HOURS` from config (default 24). The comment states: changing this number without amending DECISIONS.md D-01 + ADR-011 is a policy breach.
- `apps/api/test/isolation.spec.ts`: asserts `BREAK_GLASS.maxHours === 24`. If someone changes the config to 4 without a written reconciliation, the test fails loudly. That is deliberate — the test encodes the canonical value, not the stricter one.

## 6. Reconciliation owed (open — do not close this ADR until it is written)

A written reconciliation must answer, with evidence, and be filed as an amendment to DECISIONS.md D-01 (with a date) + an update to this ADR:

1. **Which window does the team actually need?** The grant's job is "fix a dead connection or revoke a compromised login" while the founder is unreachable. Is 4h enough for that job (diagnose + fix + verify) in practice, or does a real incident need the 24h? Answer from a timed rehearsal, not from opinion — run the break-glass drill once (dead WhatsApp mid-campaign, founder unreachable) and measure it.
2. **What is the blast radius of the extra 20 hours?** A grant that lives 24h instead of 4h extends the window for misuse. Name the mitigations that bound it (scope = one named thing; every action audit-logged; instant alert on creation + first use; second approver). If the alert (G-4) is not yet wired, say so — an unwired alert weakens the case for the longer window.
3. **Second-approver pool:** D-01's own trigger for shortening to 4h is "the second-approver pool is too small to be meaningful at this team size". At the current team size (founder + 12 + 2 external part-time, TEAMS-PHASE-3), is the pool meaningful? Name the two people. If no second person exists yet, break-glass is DISABLED until one is named — the window question is moot until then, and this ADR must say so.
4. **Review window:** 48h vs 72h — which one matches the founder's actual return pattern? If the founder is regularly unreachable for >48h, 48h is unmeetable and 72h is honest; if the founder returns within a day, 48h is the tighter control and should be adopted with a reason.

Until the reconciliation is written, **24h / 72h govern and 4h / 48h are recorded here as the superseded values**. Neither value may be changed in code without the written amendment. Guardian checks this ADR on every future break-glass edit.

- **Verification:** Verified (both values quoted from the research files read directly this session: DECISIONS.md D-01; FAILURE-REGISTRY.md:1191; PREVENTION.md:207,417; REGISTRY-CLEANUP.md:121,141). The ruling (D-01 governs) is a judgement from the stated authority hierarchy, labelled as such. **Related failures:** F-36, F-124, F-65, F-121.

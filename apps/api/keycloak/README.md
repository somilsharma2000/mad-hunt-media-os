# Keycloak realm — Agency OS

`realm.json` is the LOCAL DEV realm import (docker-compose
`start-dev --import-realm`, Keycloak 26.4). **First live run: Run17
Track B (2026-12-09)** — no Docker/JVM in the sandbox, so Temurin JRE 21
+ Keycloak 26.4.7 tarballs were downloaded and run directly
(`start-dev --import-realm`, dev-file DB). Findings: (1) import FAILED
on an unrecognized top-level `note` field — removed from realm.json,
import then succeeded; (2) a real access token (spike user, direct
grant enabled in the spike DB only) carried `aud` incl. `agency-os-api`,
`typ` Bearer, 300s lifetime, `amr: []`, no `auth_time` — audience
mapper proven, `hwk` NOT proven (no hardware key enrolled; break-glass
still fails closed); (3) that token passed the production Nest guard
over HTTP (`GET /api/auth/me` 200) with a fake identity row. Still
NOT-RUN: auth-code+PKCE browser login, WebAuthn enrolment/`hwk`,
back-channel logout delivery, Postgres-backed Keycloak.

**Run18 Worker B (2026-12-09, scripted HTTP, dev-file H2, not
browser-rendered):** shipped `realm.json` imported cleanly as-is;
auth-code+PKCE S256 login proven (no-PKCE and `plain` rejected, wrong
verifier rejected, direct grant rejected `unauthorized_client`,
`aud` incl. `agency-os-api`, 300s, `auth_time` present, password-only
`amr: []`); back-channel logout delivered to the shipped
`localhost:3001` URL (stub listener, not the Nest handler) with valid
RS256 `logout_token` (events/sid/sub/aud verified, no nonce).
WebAuthn: shipped realm has **no `authenticationFlows`**, so the
default browser flow's WebAuthn Authenticator execution is
**DISABLED** — an enrolled key is never prompted and `amr` stays `[]`.
In the spike DB only, enabling it + attaching authenticator-config
`default.reference.value=hwk` made a **software** authenticator
(packed self-attestation, zero AAGUID, key in a Node process) enrol,
log in, and receive `amr: ["hwk"]`. `fmt=none` attestation was
rejected by the direct-attestation policy, but packed self-attestation
was accepted: **`hwk` here is config-asserted, not hardware-attested**
while `webAuthnPolicyAcceptableAaguids` is empty. Do NOT ship the
`hwk` reference (or trust break-glass `hwk`) until real hardware
enrolment + an AAGUID allowlist / attestation-trust decision are in
place; break-glass remains fail-closed. Postgres-backed Keycloak and
Docker path still NOT-RUN (no Docker/Postgres in sandbox).

## What the realm configures

- **AMR**: `oidc-amr-mapper` on the `agency-os-web` client, access-token
  claim on. Break-glass requires `amr` to contain `hwk` (RFC 8176
  hardware-secured key) with a fresh `auth_time`; without the mapper
  `amr` is absent and break-glass fails closed by design.
- **Audience**: `oidc-audience-mapper` on `agency-os-web` adding
  `agency-os-api` to `aud`. The API must run with
  `KEYCLOAK_AUDIENCE=agency-os-api` (required in production by
  `auth/oidc.ts`).
- **Back-channel logout**: `backchannel.logout.url` =
  `http://localhost:3001/api/auth/backchannel-logout` (the Nest route is
  `POST /api/auth/backchannel-logout`), `session.required=true`,
  `revoke.offline.tokens=true`.
- **WebAuthn (hwk)**: cross-platform (roaming hardware key) attachment,
  user verification `required`, direct attestation, ES256/RS256, for both
  the 2FA and passwordless policies. `webauthn-register` /
  `CONFIGURE_TOTP` required actions are enabled but NOT default actions —
  enrolment enforcement per role is a live-flow decision, not silently
  imposed here.
- **Lifetimes/policy**: access token 300s, SSO idle 1800s / max 28800s,
  password policy (12+, mixed classes, history 5), brute-force lockout
  (5 failures, escalating wait), TOTP SHA-256/6/30, user+admin events on
  (90-day retention), PKCE S256, no implicit/direct grants, no
  self-registration.

## Replace before ANY non-local import

1. `agency-os-web` `redirectUris` / `webOrigins` /
   `post.logout.redirect.uris` — localhost only here; exact HTTPS
   origins in prod, never a bare wildcard.
2. `backchannel.logout.url` — Keycloak in Docker cannot reach host
   `localhost`: use `http://host.docker.internal:3001/...` for local
   Docker, the public HTTPS API URL in prod.
3. `webAuthnPolicyRpId` / `webAuthnPolicyPasswordlessRpId` — unset here
   (hostname-derived); set to the production auth hostname BEFORE anyone
   enrols a key. Changing RP ID later invalidates enrolled credentials.
4. `sslRequired: external` stays; prod Keycloak must be HTTPS.

## Live verification checklist (first real Keycloak run)

1. Import realm; confirm no import errors; confirm clients, mappers,
   policies above in the admin console.
2. Create a test Super Admin + matching OS `User` row (`keycloakId` =
   token `sub`); enrol a cross-platform hardware key.
3. Log in via `agency-os-web` (auth code + PKCE). Decode the access
   token and assert: `aud` contains `agency-os-api`, `amr` contains
   `hwk`, `auth_time` present, lifetime ≤ 300s, `typ` Bearer.
   - If `amr` lacks `hwk` (expected with the shipped realm: WebAuthn
     execution DISABLED, no reference config): enable the WebAuthn
     Authenticator execution (ALTERNATIVE) in Browser → Conditional
     2FA and attach authenticator-config
     `default.reference.value=hwk` (+ `default.reference.maxAge`),
     re-login, re-check, then re-export the realm and commit the
     exported flow definition (do not hand-copy a flow into this file
     untested — a wrong flow breaks all logins). Run18 proved a
     software key then also gets `hwk`, so this step is only valid
     together with hardware enrolment + AAGUID allowlist.
4. Call an authenticated API route with the token (200) and with a token
   minted for another audience (401).
5. Log out at Keycloak; confirm the back-channel POST reaches
   `/api/auth/backchannel-logout` and the session's next API call is 401
   (revocation row written).
6. Break-glass: request + approve with fresh hardware MFA succeeds;
   password-only token is refused.
7. Preview-as-member: start preview, call a GET route with
   `x-preview-session-id` (target scope, `PREVIEW_ACCESSED` audit row),
   confirm a POST with the header is 403 and an expired session is 403.

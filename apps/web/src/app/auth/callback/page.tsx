// apps/web/src/app/auth/callback/page.tsx — Run19 Worker B.
// OIDC redirect target (<origin>/auth/callback must be in the realm
// client's redirectUris). Reads code/state once, strips them from the
// URL immediately (code must not sit in history), exchanges via PKCE,
// then navigates CLIENT-SIDE to the destination (Run20: tokens are
// memory-only, a hard navigation would destroy the session just
// created) so app/page.tsx restores in authenticated mode from the
// memory token + GET /api/auth/me.
"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard, authBodyText, authPrimaryButton, authSecondaryLink } from "../AuthCard";
import { completeCallback } from "../oidc";

export default function CallbackPage() {
  const router = useRouter();
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // StrictMode double-mount guard: the authorization code and the
    // pending PKCE record are single-use; a second exchange would fail
    // and overwrite a successful first one with an error screen.
    if (started.current) return;
    started.current = true;
    const search = window.location.search;
    window.history.replaceState(null, "", "/auth/callback");
    completeCallback(search)
      .then(({ returnTo }) => {
        router.replace(returnTo);
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error
            ? err.message
            : "Sign-in did not complete. Try again.",
        );
      });
  }, [router]);

  if (error) {
    return (
      <AuthCard title="Sign-in did not complete">
        <p role="alert" style={authBodyText}>
          {error}
        </p>
        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <Link href="/auth/login" style={authPrimaryButton}>
            Try sign-in again
          </Link>
          <Link href="/" style={authSecondaryLink}>
            Back to the workspace preview
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Signing you in">
      <p role="status" style={authBodyText}>
        Verifying your sign-in and loading your workspace…
      </p>
    </AuthCard>
  );
}

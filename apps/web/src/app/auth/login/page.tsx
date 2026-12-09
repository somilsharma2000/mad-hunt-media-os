// apps/web/src/app/auth/login/page.tsx — Run19 Worker B.
// Sign-in initiation. Explicit button (no auto-redirect: an automatic
// bounce would loop forever if Keycloak or the callback misbehaves).
// When OIDC/API env is unset this is an honest setup-pending screen and
// the demo preview at / is untouched.
"use client";

import { useState } from "react";
import Link from "next/link";
import { isApiConfigured, getAccessToken } from "@/lib/api";
import { AuthCard, authBodyText, authSecondaryLink } from "../AuthCard";
import { Button } from "@/components/ui/Button";
import { beginLogin, isOidcConfigured, sanitizeReturnTo } from "../oidc";

export default function LoginPage() {
  const [returnTo] = useState(() =>
    typeof window === "undefined"
      ? "/"
      : sanitizeReturnTo(new URLSearchParams(window.location.search).get("returnTo")),
  );
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = isOidcConfigured() && isApiConfigured();

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      window.location.assign(await beginLogin({ returnTo }));
    } catch {
      setStarting(false);
      setError("Sign-in could not be started. Try again.");
    }
  };

  if (!configured) {
    return (
      <AuthCard title="Sign-in is setup pending">
        <p style={authBodyText}>
          Workspace sign-in is not configured for this deployment yet.
          No account session can be started here.
        </p>
        <Link href="/" style={authSecondaryLink}>
          Back to the workspace preview
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Mad Hunt Media OS">
      <p style={authBodyText}>
        Sign in with your workspace account. Your role and access come
        from your account — they cannot be chosen on this screen.
      </p>
      {error ? (
        <p role="alert" style={{ ...authBodyText, color: "var(--danger)" }}>
          {error}
        </p>
      ) : null}
      <Button
        variant="primary"
        onClick={start}
        pending={starting}
        pendingLabel="Opening sign-in…"
        style={{ minHeight: 48, padding: "10px 18px", borderRadius: 12, fontSize: 15 }}
      >
        Sign in
      </Button>
      {getAccessToken() ? (
        <p style={{ ...authBodyText, margin: "16px 0 0" }}>
          A session is already active in this tab.{" "}
          <Link href={returnTo} style={authSecondaryLink}>
            Continue to the workspace
          </Link>
          {", "}
          <Link href="/auth/logout" style={authSecondaryLink}>
            sign out
          </Link>
          {", or sign in again to replace it. Sessions are kept in tab "}
          memory only — reloading the page means signing in again.
        </p>
      ) : null}
    </AuthCard>
  );
}

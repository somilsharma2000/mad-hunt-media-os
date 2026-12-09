// apps/web/src/app/auth/logout/page.tsx — Run20 Worker C.
// Sign-out confirmation. Explicit button (no auto-redirect on load: a
// bare link/preview fetch must not end a session). Configured: clears
// memory tokens + PKCE pending + legacy storage, then redirects to
// Keycloak end-session (RP-initiated logout) which returns to
// /auth/login. Unconfigured (founder preview): setup-pending screen,
// local artifacts still cleared, zero fetches, no redirect invented.
// Reach this page via client-side navigation (next/link) from inside
// the app so the memory ID token survives as id_token_hint; a direct
// load still works, Keycloak may just ask for confirmation itself.
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isApiConfigured } from "@/lib/api";
import { AuthCard, authBodyText, authSecondaryLink } from "../AuthCard";
import { Button } from "@/components/ui/Button";
import { beginSignOut, clearSession, hasMemorySession, isOidcConfigured } from "../oidc";

export default function LogoutPage() {
  const router = useRouter();
  // Memory-only session: present only after client-side navigation
  // from inside the app; a direct load (hydrated HTML) has none, so
  // the initializer matches the prerendered output either way.
  const [hadSession] = useState(() => hasMemorySession());
  const [signingOut, setSigningOut] = useState(false);
  const configured = isOidcConfigured() && isApiConfigured();

  useEffect(() => {
    if (!configured) {
      // Preview safety: drop any stale local artifacts, fetch nothing.
      clearSession();
    }
  }, [configured]);

  const signOut = () => {
    setSigningOut(true);
    const url = beginSignOut();
    if (url) {
      window.location.assign(url);
    } else {
      // Config vanished between render and click: local session is
      // already cleared by beginSignOut; stay honest, go to login.
      router.push("/auth/login");
    }
  };

  if (!configured) {
    return (
      <AuthCard title="Sign-out is setup pending">
        <p style={authBodyText}>
          Workspace sign-in is not configured for this deployment yet, so
          there is no account session to end here. Any local session
          artifacts in this tab have been cleared.
        </p>
        <Link href="/" style={authSecondaryLink}>
          Back to the workspace preview
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Sign out">
      <p style={authBodyText}>
        {!hadSession
          ? "No session token is held in this tab. Signing out will still end your workspace sign-in session if one exists."
          : "This ends your workspace session in this tab and at the sign-in service. You will need to sign in again to continue."}
      </p>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <Button
          variant="primary"
          onClick={signOut}
          pending={signingOut}
          pendingLabel="Signing out…"
          style={{ minHeight: 48, padding: "10px 18px", borderRadius: 12, fontSize: 15 }}
        >
          Sign out
        </Button>
        <Link href="/" style={authSecondaryLink}>
          Stay signed in
        </Link>
      </div>
    </AuthCard>
  );
}

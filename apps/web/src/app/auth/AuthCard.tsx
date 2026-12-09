// apps/web/src/app/auth/AuthCard.tsx — Run19 Worker B.
// Shared calm card for /auth/login + /auth/callback, matching the
// RoleGate treatment in app/page.tsx (ivory canvas, paper card, maroon
// accent only). No demo figures, no role claims on these screens.
"use client";

import type { ReactNode } from "react";
import { theme } from "@/lib/theme";

export function AuthCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const C = theme.colors;
  // <main>: auth screens have no shell, so this card IS the page's one
  // main landmark (R29 axe: landmark-one-main + region on /auth/login).
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: C.ivory,
        color: C.ink,
        fontFamily: theme.fonts.ui,
        padding: 20,
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          maxWidth: 460,
          width: "100%",
          background: C.paper,
          border: `1px solid ${C.border}`,
          borderRadius: theme.radius.modal,
          boxShadow: theme.shadow.card,
          padding: "28px 28px 24px",
          boxSizing: "border-box",
        }}
      >
        <div
          aria-hidden
          style={{ width: 36, height: 3, borderRadius: 999, background: C.brass, marginBottom: 18 }}
        />
        <p
          style={{
            display: "inline-block",
            margin: "0 0 14px",
            padding: "3px 10px",
            borderRadius: 999,
            border: `1px solid ${C.border}`,
            background: C.raised,
            color: C.ink2,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.08em",
          }}
        >
          WORKSPACE ACCESS
        </p>
        <h1
          className="font-display"
          style={{ margin: "0 0 6px", fontSize: 26, lineHeight: 1.25, color: C.ink }}
        >
          {title}
        </h1>
        {children}
      </div>
    </main>
  );
}

export const authBodyText = {
  margin: "0 0 20px",
  fontSize: 14,
  lineHeight: 1.55,
  color: theme.colors.ink2,
} as const;

export const authPrimaryButton = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 48,
  padding: "10px 18px",
  borderRadius: 12,
  border: `1px solid ${theme.colors.maroon}`,
  background: theme.colors.maroon,
  color: theme.colors.textOnAccent,
  fontFamily: theme.fonts.ui,
  fontSize: 15,
  fontWeight: 650,
  cursor: "pointer",
  textDecoration: "none",
  boxSizing: "border-box",
} as const;

export const authSecondaryLink = {
  // ≥44px touch target (E defect 6: the back link measured 17px tall
  // and is the only control on the setup-pending auth screens).
  display: "inline-flex",
  alignItems: "center",
  minHeight: 44,
  padding: "0 4px",
  color: theme.colors.maroon,
  fontSize: 14,
  fontWeight: 600,
  boxSizing: "border-box",
} as const;

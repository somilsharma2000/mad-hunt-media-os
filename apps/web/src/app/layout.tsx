import type { Metadata, Viewport } from "next";
import { Fraunces, Inter, Caveat } from "next/font/google";
import { ConnectivityBanner } from "@/components/ui/ConnectivityBanner";
import "./globals.css";

// Run25-E (audit C-31): viewport-fit=cover so safe-area insets work on
// notched phones; theme-color matches the ivory canvas (--ivory).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f7f2e9",
};

// DS-D-08 (run11): fonts never loaded — layout.tsx loaded NO fonts, so
// Fraunces rendered as Georgia and Inter as system sans. next/font/google
// bundles the files at build time and wires them to the CSS variables in
// globals.css (--font-display / --font-sans / --font-hand). Fraunces
// 600/700 only (900 is for the marketing site), Inter 400–700 only
// (never 300 or 800/900 in UI), Caveat 500/600. Verify in the built output
// that the font files are bundled (.next/static) and the rendered
// font-family is the real face, not the fallback.
const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["600", "700"],
  variable: "--font-fraunces",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
  display: "swap",
});

const caveat = Caveat({
  subsets: ["latin"],
  weight: ["500", "600"],
  variable: "--font-caveat",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Mad Hunt Media OS",
  description:
    "Mad Hunt Media OS — internal operating system for Mad Hunt Media.",
  // Run 15 stop-the-bleeding (F-349): internal OS, no access control on
  // the public URL yet — keep it out of search indexes. Belt-and-braces
  // with the X-Robots-Tag header in next.config.ts. This is not access
  // control; anyone with the link can still open it.
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: { index: false, follow: false },
  },
  // Inline SVG favicon (charcoal-plum tile, ivory serif M — the sidebar
  // brand anchor in miniature). A data URI keeps this in the owned layout
  // file: no binary asset, no extra route, and no /favicon.ico 404.
  icons: {
    icon: [
      {
        url:
          "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
              '<rect width="64" height="64" rx="14" fill="#2A2027"/>' +
              '<text x="32" y="45" text-anchor="middle" ' +
              'font-family="Georgia,serif" font-size="38" font-weight="600" ' +
              'fill="#F7F2E9">M</text></svg>',
          ),
        type: "image/svg+xml",
      },
    ],
  },
};

// Pre-paint reduced-motion signal (DESIGN-SYSTEM §1.6): the same key the
// in-app Settings toggle reads/writes (lib/theme.ts MOTION_PREFERENCE_KEY).
// Runs before first paint so no animation flashes before the kill-switch
// applies. Stored choice wins; otherwise the OS setting decides.
const MOTION_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem("mh-motion-preference");var r=p==="reduced"||(p!=="full"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches);document.documentElement.dataset.motion=r?"reduced":"full";}catch(e){try{if(window.matchMedia("(prefers-reduced-motion: reduce)").matches){document.documentElement.dataset.motion="reduced";}}catch(_){}}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${fraunces.variable} ${inter.variable} ${caveat.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: MOTION_BOOT_SCRIPT }} />
      </head>
      <body>
        {/* Run25-E (audit C-07): offline/stale must never be invisible. */}
        <ConnectivityBanner />
        {children}
      </body>
    </html>
  );
}

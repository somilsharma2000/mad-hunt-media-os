// R32-D premium fixture route: staff-only density proof on the run31-d
// fictional fixture. Not linked in nav (internal proof surface, never
// client-visible); RouteShell refuses client/team/no-view. Fixture
// auto-off when a real API is configured. Premium BLOCK until the same
// screen is proven on real, founder-confirmed data with human eyes.
import { RouteShell } from "@/components/shell/RouteShell";
import { PremiumFixtureScreen } from "@/components/premium/PremiumFixtureScreen";

export default function PremiumFixturePage() {
  return (
    <RouteShell title="Premium fixture" activeRoute="premium-fixture">
      <PremiumFixtureScreen />
    </RouteShell>
  );
}

// R27-A: persisted vertical slice route (client -> task -> submit ->
// exact-version client approval -> ticket). R31-B: inside the app
// shell (RouteShell: sidebar/topbar/landmarks, staff-only) instead
// of a raw form stack. Unconfigured deployments render the panel's
// honest Not sent / setup-pending state.
import { RouteShell } from "@/components/shell/RouteShell";
import { VerticalSlicePanel } from "@/components/vertical-slice/VerticalSlicePanel";

export default function VerticalSlicePage() {
  return (
    <RouteShell title="Client work slice" activeRoute="vertical-slice">
      <VerticalSlicePanel />
    </RouteShell>
  );
}

// R26-D capacity forecasting (suggestion 7, cluster 15) from existing
// schema: CapacityProfile(capacityHoursPerWeek,skills), LeavePeriod,
// Task(estimateHours,dueDate,status,assignees). Hours, never task counts
// (a 40h task != 0.5h caption). Unknown estimates are counted separately
// and excluded from hours — never assumed. Tentative (unconfirmed) work
// is caller-supplied and shown apart from committed load.
export interface CapacityPerson { userId: string; capacityHoursPerWeek: number; skills?: readonly string[] }
export interface LeaveLike { userId: string; startDate: string; endDate: string }
export interface TaskLike {
  id: string; status: string; estimateHours?: number | null;
  dueDate?: string | null; assigneeUserIds: readonly string[];
}
export interface TentativeBooking { userId: string; hours: number; weekStart: string; label: string }
export interface WeekForecast {
  userId: string; weekStart: string;
  capacityHours: number; leaveDaysInWeek: number;
  committedHours: number; tentativeHours: number;
  freeHours: number; overloaded: boolean;
  unknownEstimateTasks: number;
}
const DAY = 86_400_000;
const weekStartOf = (d: Date): Date => {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7; // Monday start
  x.setUTCDate(x.getUTCDate() - dow);
  return x;
};
export function forecastCapacity(input: {
  people: readonly CapacityPerson[];
  leave: readonly LeaveLike[];
  tasks: readonly TaskLike[];
  tentative?: readonly TentativeBooking[];
  from: Date;
  weeks?: number;
}): WeekForecast[] {
  const weeks = Math.min(Math.max(input.weeks ?? 2, 1), 12);
  const first = weekStartOf(input.from);
  const out: WeekForecast[] = [];
  for (const person of input.people) {
    for (let w = 0; w < weeks; w++) {
      const ws = new Date(first.getTime() + w * 7 * DAY);
      const we = new Date(ws.getTime() + 7 * DAY);
      // Weekday leave days (Mon-Fri) inside the week reduce capacity
      // proportionally over a 5-day week; weekend leave costs nothing.
      let leaveDays = 0;
      for (let d = 0; d < 5; d++) {
        const day = ws.getTime() + d * DAY;
        if (input.leave.some((l) => l.userId === person.userId &&
          Date.parse(l.startDate) <= day + DAY - 1 && Date.parse(l.endDate) >= day)) leaveDays += 1;
      }
      const capacity = Math.max(0, person.capacityHoursPerWeek) * ((5 - leaveDays) / 5);
      let committed = 0, unknown = 0;
      for (const t of input.tasks) {
        if (["DONE", "CANCELLED"].includes(t.status)) continue;
        if (!t.assigneeUserIds.includes(person.userId)) continue;
        const due = t.dueDate ? Date.parse(t.dueDate) : NaN;
        // Overdue open work lands in the first forecast week (slip impact),
        // future work in its due week; undated work is not silently placed.
        const inWeek = Number.isNaN(due) ? false
          : w === 0 ? due < we.getTime() : due >= ws.getTime() && due < we.getTime();
        if (!inWeek) continue;
        if (t.estimateHours == null || !(t.estimateHours > 0)) unknown += 1;
        else committed += t.estimateHours / Math.max(1, t.assigneeUserIds.length);
      }
      const tentative = (input.tentative ?? [])
        .filter((b) => b.userId === person.userId &&
          Date.parse(b.weekStart) >= ws.getTime() && Date.parse(b.weekStart) < we.getTime())
        .reduce((s, b) => s + Math.max(0, b.hours), 0);
      const free = capacity - committed - tentative;
      out.push({ userId: person.userId, weekStart: ws.toISOString().slice(0, 10),
        capacityHours: round1(capacity), leaveDaysInWeek: leaveDays,
        committedHours: round1(committed), tentativeHours: round1(tentative),
        freeHours: round1(free), overloaded: free < 0, unknownEstimateTasks: unknown });
    }
  }
  return out;
}
const round1 = (n: number) => Math.round(n * 10) / 10;

import { Hourglass } from 'lucide-react';
import { activityLabel, type ActivityCount } from '../lib/activity';

export function ActivitySignal() {
  return <span aria-hidden="true" className="ovis-signal"><i /><i /><i /></span>;
}

export function ActivityNumber({ value }: { value: number }) {
  const display = value > 99 ? '99+' : value;
  return <span key={display} className="ovis-activity inline-block">{display}</span>;
}

export function ActivityBadge({ counts }: { counts?: ActivityCount }) {
  if (!counts || !(counts.running || counts.waiting)) return null;
  const label = activityLabel(counts);
  return (
    <span className="ovis-activity inline-flex shrink-0 items-center gap-1.5 rounded-full bg-sky-400/10 px-1.5 py-0.5 text-[11px] leading-4 font-medium tabular-nums" title={label}>
      <span className="sr-only">{label}</span>
      {counts.running > 0 && <span aria-hidden="true" className="flex items-center gap-1 text-sky-400">
        <ActivitySignal /><ActivityNumber value={counts.running} />
      </span>}
      {counts.waiting > 0 && <span aria-hidden="true" className="flex items-center gap-1 text-amber-400">
        <Hourglass className="size-3" /><ActivityNumber value={counts.waiting} />
      </span>}
    </span>
  );
}

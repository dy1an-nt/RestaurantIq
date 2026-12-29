import type { ForecastNarrative } from '../../lib/advisorApi';

interface Props {
  narrative: ForecastNarrative | null;
  isLoading: boolean;
}

export default function NarrativePanel({ narrative, isLoading }: Props) {
  if (isLoading) {
    return (
      <div className="bg-surface rounded-lg shadow-panel p-6 space-y-3">
        <div className="h-4 bg-navy-50 rounded animate-pulse w-3/4" />
        <div className="h-4 bg-navy-50 rounded animate-pulse w-full" />
        <div className="h-4 bg-navy-50 rounded animate-pulse w-5/6" />
      </div>
    );
  }

  if (!narrative) return null;

  return (
    <div className="bg-surface rounded-lg shadow-panel p-6 space-y-6">
      <div>
        <h3 className="text-base font-semibold text-ink mb-2">This week's plan</h3>
        <p className="text-sm text-ink-2 whitespace-pre-wrap leading-relaxed">{narrative.summary}</p>
      </div>
      {narrative.callouts.length > 0 && (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 border-t border-line pt-6">
          {narrative.callouts.map((c, i) => (
            <li key={i}>
              <p className="text-sm font-semibold text-ink">{c.title}</p>
              <p className="text-sm text-ink-2 mt-1">{c.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

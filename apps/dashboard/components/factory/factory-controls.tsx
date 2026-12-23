'use client';

import { Minus, Plus } from 'lucide-react';
import { useId } from 'react';
import { SCORING_CONCURRENCY_MAX } from '@/lib/factory/types';
import { useFactoryControls } from './factory-context';

export function FactoryControls() {
  const id = useId();
  const { threshold, onThreshold, scoringConcurrency, onScoringConcurrency } = useFactoryControls();
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <div>
        <label className="fc-pop__label" htmlFor={`${id}-threshold`}>
          <span>Good match from</span>
          <output htmlFor={`${id}-threshold`} data-tone="good">
            {threshold}%
          </output>
        </label>
        <input
          id={`${id}-threshold`}
          type="range"
          min={50}
          max={95}
          step={1}
          value={threshold}
          aria-describedby={`${id}-note`}
          onChange={(event) => onThreshold(Number(event.target.value))}
        />
        <p className="fc-pop__note" id={`${id}-note`}>
          Jobs at or above this score go to Good Jobs. It applies to jobs scored from now on.
        </p>
      </div>
      <div>
        <div className="fc-pop__label">
          <span>Jobs scored at the same time</span>
        </div>
        <fieldset className="fc-stepper">
          <legend className="sr-only">Scoring machines</legend>
          <button
            type="button"
            className="fc-btn fc-btn--icon"
            aria-label="Fewer scoring machines"
            disabled={scoringConcurrency <= 1}
            onClick={() => onScoringConcurrency(scoringConcurrency - 1)}
          >
            <Minus aria-hidden strokeWidth={1.75} />
          </button>
          <output aria-live="polite">{scoringConcurrency}</output>
          <button
            type="button"
            className="fc-btn fc-btn--icon"
            aria-label="More scoring machines"
            disabled={scoringConcurrency >= SCORING_CONCURRENCY_MAX}
            onClick={() => onScoringConcurrency(scoringConcurrency + 1)}
          >
            <Plus aria-hidden strokeWidth={1.75} />
          </button>
        </fieldset>
        <p className="fc-pop__note">More is faster and uses your plan’s limit sooner.</p>
      </div>
    </div>
  );
}

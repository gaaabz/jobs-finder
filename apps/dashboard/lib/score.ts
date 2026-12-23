/**
 * The score bands.
 *
 * Every band ships with its word. Colour is never the only carrier of the verdict — the
 * hue is there to make a column scannable, the word is there to make it readable, and an
 * unscored job says so instead of being drawn as a zero.
 */

export type ScoreBand = 'excellent' | 'strong' | 'partial' | 'weak' | 'unscored';

export interface ScoreDisplay {
  /** The number itself, or an em dash when there is no verdict yet. */
  value: string;
  band: ScoreBand;
  word: string;
  /** Text colour for the number. The word underneath always renders muted. */
  className: string;
}

const UNSCORED: ScoreDisplay = {
  value: '—',
  band: 'unscored',
  word: 'Not scored yet',
  className: 'text-muted-foreground',
};

export function describeScore(score: number | null): ScoreDisplay {
  if (score === null) return UNSCORED;

  const value = String(score);
  if (score >= 85) {
    return { value, band: 'excellent', word: 'Excellent match', className: 'text-score-excellent' };
  }
  if (score >= 70) {
    return { value, band: 'strong', word: 'Strong match', className: 'text-score-strong' };
  }
  if (score >= 50) {
    return { value, band: 'partial', word: 'Partial match', className: 'text-score-partial' };
  }
  return { value, band: 'weak', word: 'Weak match', className: 'text-score-weak' };
}

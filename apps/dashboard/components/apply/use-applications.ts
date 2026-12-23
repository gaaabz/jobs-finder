'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { readApplications } from '@/lib/apply/actions';
import { activeApplications, clampDockWidth, justFinished, needsUser } from '@/lib/apply/dock';
import { APPLY_POLL_MS, type ApplicationsView, type ApplicationView } from '@/lib/apply/types';

declare global {
  interface Window {
    onApplyAttention?: (
      listener: (value: { attemptId: string; open: boolean }) => void,
    ) => () => void;
  }
}

export type DockMode = 'closed' | 'preview' | 'sidebar';

const IDLE_POLL_MS = 10_000;
const WIDTH_KEY = 'jobs-finder:apply-width';

let chimed = 0;

function chime(): void {
  if (Date.now() - chimed < 2_000) return;
  chimed = Date.now();
  const audio = new AudioContext();
  for (const [index, pitch] of [660, 880].entries()) {
    const start = audio.currentTime + index * 0.16;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
    tone.connect(volume).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.5);
    if (index === 1) tone.onended = () => void audio.close();
  }
}

export function useApplications(onFinished: (item: ApplicationView) => void) {
  const [view, setView] = useState<ApplicationsView | null>(null);
  const [mode, setMode] = useState<DockMode>('preview');
  const [chosen, setChosen] = useState<string | null>(null);
  const [width, setWidth] = useState(760);
  const previous = useRef<ApplicationView[]>([]);
  const finished = useRef(onFinished);
  finished.current = onFinished;

  const refresh = useCallback(async () => {
    const next = await readApplications().catch(() => null);
    if (!next) return;
    for (const item of justFinished(previous.current, next.items)) finished.current(item);
    previous.current = next.items;
    setView(next);
  }, []);

  const active = activeApplications(view?.items ?? []);
  const busy = mode === 'sidebar' || active.length > 0;
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), busy ? APPLY_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, busy]);

  useEffect(
    () =>
      window.onApplyAttention?.(({ attemptId, open }) => {
        if (open) {
          setChosen(attemptId);
          setMode('sidebar');
        } else {
          chime();
          setMode((current) => (current === 'closed' ? 'preview' : current));
        }
        void refresh();
      }),
    [refresh],
  );

  useEffect(() => {
    const fit = () =>
      setWidth((current) =>
        clampDockWidth(Number(localStorage.getItem(WIDTH_KEY)) || current, window.innerWidth),
      );
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const resize = useCallback((next: number) => {
    const fitted = clampDockWidth(next, window.innerWidth);
    localStorage.setItem(WIDTH_KEY, String(fitted));
    setWidth(fitted);
  }, []);

  const open = useCallback((id: string | null) => {
    setChosen(id);
    setMode('sidebar');
  }, []);

  return {
    view,
    active,
    waiting: active.filter(needsUser).length,
    mode,
    setMode,
    chosen,
    open,
    width,
    resize,
    refresh,
  };
}

export type Applications = ReturnType<typeof useApplications>;

const DEFAULT_DELAY = 1000;

export const timer = {
  now: (): number => Date.now(),
  sleep: (ms: number, callback: () => void): void => {
    setTimeout(callback, ms);
  },
};

export function pollDelay(
  header: string | undefined,
  pollCount: number
): number {
  const delays = (header || '').split(',').map(entry => {
    const value = entry.trim();
    return /^\d+$/.test(value) ? Number.parseInt(value, 10) : DEFAULT_DELAY;
  });

  return delays[Math.min(pollCount, delays.length - 1)];
}

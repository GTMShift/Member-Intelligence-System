const MS_PER_DAY = 1000 * 60 * 60 * 24;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatTimestamp(timestamp: string | null | undefined): string {
  if (!timestamp) {
    return '—';
  }

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const diffDays = Math.floor(
    (startOfDay(new Date()).getTime() - startOfDay(date).getTime()) / MS_PER_DAY,
  );

  if (diffDays === 0) {
    return 'today';
  }

  if (diffDays === 1) {
    return 'yesterday';
  }

  if (diffDays >= 2 && diffDays <= 6) {
    return `${diffDays} days ago`;
  }

  if (diffDays >= 7 && diffDays < 30) {
    const weeks = Math.floor(diffDays / 7);
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
  }

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function fullName(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): string {
  const first = firstName?.trim() ?? '';
  const last = lastName?.trim() ?? '';
  const combined = `${first} ${last}`.trim();

  return combined || '—';
}

/**
 * Formats a phone number for display. US/Canada numbers (10 digits, or 11
 * starting with 1) become `+1 (309) 445-3225`. Anything else is returned
 * trimmed, unchanged, so international numbers are never mangled. Display
 * only: the stored value is not modified.
 */
export function formatPhone(phone: string | null | undefined): string | null {
  const trimmed = phone?.trim();
  if (!trimmed) return null;

  // Ignore a trailing extension when counting digits.
  const [main, extension] = trimmed.split(/\s*(?:ext\.?|x|#)\s*/i);
  const digits = main.replace(/\D/g, '');
  const national =
    digits.length === 10 ? digits : digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : null;

  if (!national || (main.trim().startsWith('+') && !main.trim().startsWith('+1'))) {
    return trimmed;
  }

  const formatted = `+1 (${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
  return extension ? `${formatted} ext. ${extension}` : formatted;
}

/** Returns whichever of the timestamps is most recent, ignoring empty or invalid values. */
export function latestTimestamp(...timestamps: (string | null | undefined)[]): string | null {
  let latest: string | null = null;
  let latestTime = -Infinity;
  for (const timestamp of timestamps) {
    if (!timestamp) continue;
    const time = new Date(timestamp).getTime();
    if (!Number.isNaN(time) && time > latestTime) {
      latest = timestamp;
      latestTime = time;
    }
  }
  return latest;
}

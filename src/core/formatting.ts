export function unique(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}

export function normalizeText(value: string) {
  return value.trim().toLowerCase();
}

export function toMermaidId(value: string) {
  return value.replace(/[^a-zA-Z0-9]/g, '_');
}

export function toSentenceList(items: string[]) {
  return items.map((item) => `- ${item}`).join('\n');
}

export function topN<T>(items: T[], count: number) {
  return items.slice(0, count);
}

export function truncate(value: string, maxLength: number) {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

export function scoreLabel(score: number) {
  if (score >= 85) {
    return 'Ready';
  }
  if (score >= 65) {
    return 'Conditional';
  }
  return 'At risk';
}

export function extractTicketKeys(values: string[]) {
  const matches = values.flatMap((value) => value.match(/[A-Z][A-Z0-9]+-\d+/g) ?? []);
  return unique(matches);
}

export function summarisePaths(paths: string[]) {
  const groups = new Map<string, number>();

  for (const path of paths) {
    const parts = path.split('/').filter(Boolean);
    const key = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0] ?? 'root';
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }

  return [...groups.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([group, count]) => ({ group, count }));
}

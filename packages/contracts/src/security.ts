const KNOWN_INSECURE_SECRET_PATTERNS = [
  "default-secure-",
  "local-development-secret",
  "change-me",
  "changeme",
  "replace-with",
  "password",
  "qwerty",
  "123456",
  "letmein",
  "admin123",
  "enterprise-secret-key",
];

function computeShannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isWeakOrPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 32) return true;
  const lower = trimmed.toLowerCase();
  if (KNOWN_INSECURE_SECRET_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return true;
  }
  if (/^(.{1,16})\1+$/.test(trimmed)) {
    return true;
  }
  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 10) {
    return true;
  }
  return computeShannonEntropy(trimmed) < 3.0;
}

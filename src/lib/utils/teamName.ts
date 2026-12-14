// Shared team-name normalization + fuzzy matching for the Team Picks vertical.
// The Odds API, ESPN, and MLB Stats API each spell team names slightly
// differently ("Arizona Diamondbacks" vs "D-backs" vs accents), so we normalize
// to a lowercase, accent-stripped, alphanumeric form and match on substrings.

const COMBINING = new RegExp("[\\u0300-\\u036f]", "g");

// ESPN often abbreviates city prefixes ("LA Clippers", "NY Giants") while
// The Odds API spells them out ("Los Angeles Clippers", "New York Giants").
const CITY_ABBREVS: readonly [RegExp, string][] = [
  [/^la\b/, "los angeles"],
  [/^ny\b/, "new york"],
  [/^sf\b/, "san francisco"],
  [/^tb\b/, "tampa bay"],
  [/^kc\b/, "kansas city"],
  [/^ne\b/, "new england"],
  [/^gb\b/, "green bay"],
  [/^no\b/, "new orleans"],
  [/^lv\b/, "las vegas"],
];

export function normalizeTeamName(s: string): string {
  let out = s
    .toLowerCase()
    .normalize("NFD")
    .replace(COMBINING, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, full] of CITY_ABBREVS) {
    if (re.test(out)) {
      out = out.replace(re, full);
      break;
    }
  }
  return out;
}

/** True when two team names refer to the same team (exact or substring). */
export function teamsMatch(a: string, b: string): boolean {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

/**
 * Look up a value in a map keyed by normalized team name, tolerating naming
 * differences (exact key first, then a substring scan).
 */
export function lookupTeam<T>(map: Map<string, T>, name: string): T | undefined {
  const key = normalizeTeamName(name);
  if (!key) return undefined;
  if (map.has(key)) return map.get(key);
  for (const [k, v] of map) {
    if (k && (k === key || k.includes(key) || key.includes(k))) return v;
  }
  return undefined;
}

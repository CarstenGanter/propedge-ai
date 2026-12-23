import { DEFAULT_MAX_ALERTS_PER_DAY } from "@/lib/autoScoutPlan";

/** Runtime detection of which data sources are configured/available. */

export interface ProviderContext {
  /** Force deterministic demo research (used for demo props / demo mode). */
  demo: boolean;
  /** Allow live network calls to free public endpoints. */
  enableWebResearch: boolean;
}

export interface ProviderStatus {
  key: string;
  label: string;
  configured: boolean;
  detail: string;
}

export function envFlag(name: string): boolean {
  const v = process.env[name];
  return v === "true" || v === "1" || v === "yes";
}

export function hasKey(name: string): boolean {
  return Boolean(process.env[name] && process.env[name]!.trim().length > 0);
}

/** Snapshot of provider configuration for the Settings page. */
export function getProviderStatuses(): ProviderStatus[] {
  return [
    {
      key: "espn",
      label: "ESPN public API (no key)",
      configured: envFlag("ENABLE_WEB_RESEARCH"),
      detail: envFlag("ENABLE_WEB_RESEARCH")
        ? "Live research enabled — box scores & schedules via ESPN public endpoints."
        : "Set ENABLE_WEB_RESEARCH=true to fetch live box scores/schedules.",
    },
    {
      key: "openmeteo",
      label: "Open-Meteo weather (no key)",
      configured: envFlag("ENABLE_WEB_RESEARCH"),
      detail: envFlag("ENABLE_WEB_RESEARCH")
        ? "NFL kickoff forecasts (temperature, wind, precipitation) for outdoor stadiums."
        : "Enabled together with live research — NFL kickoff wind/rain/cold checks.",
    },
    {
      key: "sportsdata",
      label: "SportsDataIO",
      configured: hasKey("SPORTSDATA_API_KEY"),
      detail: hasKey("SPORTSDATA_API_KEY") ? "API key detected." : "No key — using manual/demo data.",
    },
    {
      key: "odds",
      label: "The Odds API",
      configured: hasKey("ODDS_API_KEY"),
      detail: hasKey("ODDS_API_KEY") ? "API key detected." : "No key — market comparison limited to manual input.",
    },
    {
      key: "sportsgameodds",
      label: "SportsGameOdds API v2 ($0 Amateur)",
      configured: hasKey("SPORTSGAMEODDS_API_KEY"),
      detail: hasKey("SPORTSGAMEODDS_API_KEY")
        ? "Connected — 2,500 free events/mo (7 US sportsbooks). Powers closing-line capture & fallback slates at 0 Odds API credits."
        : "Optional free key (SPORTSGAMEODDS_API_KEY) — 2,500 events/mo for zero-credit closing lines & fallback slates.",
    },
    {
      key: "news",
      label: "News API",
      configured: hasKey("NEWS_API_KEY"),
      detail: hasKey("NEWS_API_KEY") ? "API key detected." : "No key — injury/news must be entered manually.",
    },
    {
      key: "search",
      label: "Web search (Tavily/SerpAPI)",
      configured: hasKey("SEARCH_API_KEY"),
      detail: hasKey("SEARCH_API_KEY") ? "API key detected." : "No key — sentiment summaries limited.",
    },
    {
      key: "balldontlie",
      label: "balldontlie (NBA)",
      configured: hasKey("BALLDONTLIE_API_KEY"),
      detail: hasKey("BALLDONTLIE_API_KEY") ? "API key detected." : "Optional free key for richer NBA stats.",
    },
    {
      key: "autoscout",
      label: "Auto-Scout Pixel & Email Alerts",
      configured: hasKey("ALERT_NTFY_TOPIC") || (hasKey("ALERT_EMAIL_TO") && (hasKey("RESEND_API_KEY") || hasKey("SMTP_PASS"))),
      detail: [
        hasKey("ALERT_NTFY_TOPIC") ? "Pixel push (ntfy) active" : "Add ALERT_NTFY_TOPIC for free Pixel push",
        hasKey("ALERT_EMAIL_TO") && (hasKey("RESEND_API_KEY") || hasKey("SMTP_PASS"))
          ? "Email alerts active"
          : "Optional: add SMTP_USER + SMTP_PASS (Gmail App Password) for email",
        `Max stake cap: $${process.env.ALERT_MAX_STAKE || "5"}`,
        `Max PLAY alerts a day: ${process.env.ALERT_MAX_PER_DAY || DEFAULT_MAX_ALERTS_PER_DAY}`,
      ].join(" · "),
    },
  ];
}

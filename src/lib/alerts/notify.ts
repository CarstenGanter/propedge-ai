import { execFile } from "node:child_process";
import tls from "node:tls";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface AlertPayload {
  title: string;
  body: string;
  /** ntfy priority: 1 (min) .. 5 (urgent). Default 4 (high). */
  priority?: 1 | 2 | 3 | 4 | 5;
  /** Optional ntfy emoji tags (e.g. ["moneybag", "basketball"]). */
  tags?: string[];
  /** Optional click URL (e.g. http://localhost:3000/parlays). */
  clickUrl?: string;
}

export interface AlertChannelResult {
  channel: "ntfy" | "email-resend" | "email-smtp" | "macos";
  ok: boolean;
  detail: string;
}

export interface AlertDeliveryReport {
  sentAny: boolean;
  results: AlertChannelResult[];
}

/**
 * Push notification to Android (Pixel) / iOS / Web via free ntfy.sh.
 * Install the free "ntfy" app on Pixel and subscribe to ALERT_NTFY_TOPIC.
 */
async function sendNtfyPush(topic: string, payload: AlertPayload): Promise<AlertChannelResult> {
  const cleanTopic = topic.trim().replace(/^https?:\/\/ntfy\.sh\//i, "").replace(/^\/+/, "");
  if (!cleanTopic) {
    return { channel: "ntfy", ok: false, detail: "Empty ALERT_NTFY_TOPIC" };
  }
  const server = (process.env.ALERT_NTFY_SERVER || "https://ntfy.sh").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Title: payload.title.replace(/[\r\n]+/g, " ").slice(0, 120),
    Priority: String(payload.priority ?? 4),
    "Content-Type": "text/plain; charset=utf-8",
  };
  if (payload.tags?.length) headers.Tags = payload.tags.join(",");
  if (payload.clickUrl) headers.Click = payload.clickUrl;

  try {
    const res = await fetch(`${server}/${encodeURIComponent(cleanTopic)}`, {
      method: "POST",
      headers,
      body: payload.body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { channel: "ntfy", ok: false, detail: `HTTP ${res.status}: ${txt.slice(0, 120)}` };
    }
    return { channel: "ntfy", ok: true, detail: `Pushed to ${server}/${cleanTopic}` };
  } catch (err) {
    return {
      channel: "ntfy",
      ok: false,
      detail: err instanceof Error ? err.message : "ntfy request failed",
    };
  }
}

/** Optional email via Resend free tier (100 emails/day). */
async function sendResendEmail(
  apiKey: string,
  to: string,
  payload: AlertPayload,
): Promise<AlertChannelResult> {
  const from = process.env.ALERT_EMAIL_FROM?.trim() || "PropEdge Auto-Scout <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to.trim()],
        subject: payload.title,
        text: payload.body,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { channel: "email-resend", ok: false, detail: `HTTP ${res.status}: ${txt.slice(0, 120)}` };
    }
    return { channel: "email-resend", ok: true, detail: `Emailed ${to.trim()}` };
  } catch (err) {
    return {
      channel: "email-resend",
      ok: false,
      detail: err instanceof Error ? err.message : "Resend request failed",
    };
  }
}

/** Zero-dependency Gmail/SMTP over implicit TLS (port 465) using a Gmail App Password. */
async function sendSmtpEmail(
  opts: { host: string; port: number; user: string; pass: string; to: string },
  payload: AlertPayload,
): Promise<AlertChannelResult> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      { host: opts.host, port: opts.port, servername: opts.host, timeout: 10_000 },
      () => {},
    );

    let buffer = "";
    let step = 0;
    let settled = false;

    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      try {
        socket.end();
      } catch {
        // ignore close error
      }
      resolve({ channel: "email-smtp", ok, detail });
    };

    const safeHeader = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
    const messageBody = [
      `From: PropEdge Auto-Scout <${safeHeader(opts.user)}>`,
      `To: <${safeHeader(opts.to)}>`,
      `Subject: ${safeHeader(payload.title)}`,
      `Date: ${new Date().toUTCString()}`,
      `Content-Type: text/plain; charset=utf-8`,
      "",
      // Dot-stuff lines beginning with "." per RFC 5321
      payload.body.replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1.."),
      "\r\n.",
    ].join("\r\n");

    const commands = [
      `EHLO propedge.local`,
      `AUTH LOGIN`,
      Buffer.from(opts.user).toString("base64"),
      Buffer.from(opts.pass).toString("base64"),
      `MAIL FROM:<${safeHeader(opts.user)}>`,
      `RCPT TO:<${safeHeader(opts.to)}>`,
      `DATA`,
      messageBody,
      `QUIT`,
    ];

    socket.on("timeout", () => finish(false, "SMTP timeout"));
    socket.on("error", (err) => finish(false, err.message));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line || line.length < 3) continue;
        // Multi-line SMTP response continues with "-" after the 3-digit code.
        if (line[3] === "-") continue;
        const code = Number(line.slice(0, 3));
        if (!Number.isFinite(code) || code >= 400) {
          finish(false, `SMTP ${line.slice(0, 120)}`);
          return;
        }
        if (step >= commands.length) {
          finish(true, `Emailed ${opts.to}`);
          return;
        }
        const cmd = commands[step++];
        socket.write(`${cmd}\r\n`);
        if (step === commands.length) {
          finish(true, `Emailed ${opts.to}`);
          return;
        }
      }
    });
  });
}

/** Native macOS notification banner (silent fallback outside macOS). */
async function sendMacNotification(payload: AlertPayload): Promise<AlertChannelResult> {
  if (process.platform !== "darwin") {
    return { channel: "macos", ok: false, detail: "Skipped (not macOS)" };
  }
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ");
  const shortBody = payload.body.split("\n").slice(0, 3).join(" | ").slice(0, 180);
  const script = `display notification "${esc(shortBody)}" with title "${esc(payload.title)}"`;
  try {
    await execFileAsync("osascript", ["-e", script], { timeout: 5_000 });
    return { channel: "macos", ok: true, detail: "Shown macOS banner" };
  } catch (err) {
    return {
      channel: "macos",
      ok: false,
      detail: err instanceof Error ? err.message : "osascript failed",
    };
  }
}

/**
 * Deliver an Auto-Scout alert across every configured free channel:
 *  1. Pixel push via ntfy.sh (ALERT_NTFY_TOPIC)
 *  2. Email via Resend (RESEND_API_KEY + ALERT_EMAIL_TO) or Gmail SMTP (SMTP_USER + SMTP_PASS + ALERT_EMAIL_TO)
 *  3. Native macOS notification banner
 */
export async function sendAlert(payload: AlertPayload): Promise<AlertDeliveryReport> {
  const tasks: Promise<AlertChannelResult>[] = [];

  const ntfyTopic = process.env.ALERT_NTFY_TOPIC?.trim();
  if (ntfyTopic) {
    tasks.push(sendNtfyPush(ntfyTopic, payload));
  }

  const emailTo = process.env.ALERT_EMAIL_TO?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim();
  if (emailTo && resendKey) {
    tasks.push(sendResendEmail(resendKey, emailTo, payload));
  } else if (emailTo && smtpUser && smtpPass) {
    tasks.push(
      sendSmtpEmail(
        {
          host: process.env.SMTP_HOST?.trim() || "smtp.gmail.com",
          port: Number(process.env.SMTP_PORT || "465"),
          user: smtpUser,
          pass: smtpPass,
          to: emailTo,
        },
        payload,
      ),
    );
  }

  if (process.env.NODE_ENV !== "test") {
    tasks.push(sendMacNotification(payload));
  }

  const results = await Promise.all(tasks);
  return {
    sentAny: results.some((r) => r.ok),
    results,
  };
}

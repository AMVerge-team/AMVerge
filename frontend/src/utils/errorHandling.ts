import { errorStack, reportCrashError } from "./crashReporter";

export type ScopedErrorOptions = {
  /** Console severity. Defaults to "error". */
  level?: "warn" | "error";
  /** Optional crash reporter category when this failure warrants anonymous telemetry. */
  reportCategory?: string;
  /** Optional video file path for technical ffprobe codec metadata (never uploaded). */
  videoPath?: string;
  /** Structured context attached to the console log for debugging. */
  context?: Record<string, unknown>;
  /** Suppress logging for expected cancellations/aborts (default: true). */
  ignoreBenignAbort?: boolean;
};

const BENIGN_CANCEL_PATTERNS = [
  /^export canceled\.?$/i,
  /^plain import canceled\.?$/i,
  /\babort(ed)?\b/i,
  /\bcancel(ed|led)\b/i,
];

export function formatErrorDetail(err: unknown): {
  message: string;
  stack?: string;
  cause?: string;
} {
  if (err instanceof Error) {
    const cause =
      "cause" in err && err.cause !== undefined
        ? formatErrorDetail(err.cause).message
        : undefined;
    return {
      message: err.message || err.name || "Unknown error",
      stack: err.stack,
      cause,
    };
  }

  if (typeof err === "string") {
    return { message: err.trim() || "Unknown error" };
  }

  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const rawMsg =
      typeof record.message === "string"
        ? record.message
        : typeof record.error === "string"
          ? record.error
          : undefined;
    if (rawMsg) {
      return {
        message: rawMsg,
        stack: typeof record.stack === "string" ? record.stack : undefined,
      };
    }
    try {
      return { message: JSON.stringify(err) };
    } catch {
      return { message: String(err) };
    }
  }

  return { message: String(err) };
}

export function isBenignCancelOrAbort(err: unknown): boolean {
  if (err instanceof DOMException && (err.name === "AbortError" || err.name === "NotAllowedError")) {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  const { message } = formatErrorDetail(err);
  return BENIGN_CANCEL_PATTERNS.some((re) => re.test(message.trim()));
}

/**
 * Logs a failure with exact file/function scope, structured context, and stack trace
 * so nothing leaks silently out of appConsole or crash reports.
 */
export function logScopedError(
  scope: string,
  err: unknown,
  options: ScopedErrorOptions = {}
): void {
  const {
    level = "error",
    reportCategory,
    videoPath,
    context,
    ignoreBenignAbort = true,
  } = options;

  if (ignoreBenignAbort && isBenignCancelOrAbort(err)) {
    return;
  }

  const detail = formatErrorDetail(err);
  const stack = detail.stack ?? errorStack(err);
  const fullMessage = detail.cause
    ? `${detail.message} (caused by: ${detail.cause})`
    : detail.message;

  const meta: Record<string, unknown> = {};
  if (context && Object.keys(context).length > 0) meta.context = context;
  if (stack) meta.stack = stack;

  if (level === "warn") {
    if (Object.keys(meta).length > 0) {
      console.warn(`[${scope}] ${fullMessage}`, meta);
    } else {
      console.warn(`[${scope}] ${fullMessage}`);
    }
  } else {
    if (Object.keys(meta).length > 0) {
      console.error(`[${scope}] ${fullMessage}`, meta);
    } else {
      console.error(`[${scope}] ${fullMessage}`);
    }
  }

  if (reportCategory) {
    void reportCrashError({
      category: reportCategory,
      message: `[${scope}] ${fullMessage}`,
      stack,
      videoPath,
    });
  }
}

/**
 * Builds an informative user-facing error message with root cause and optional guidance.
 */
export function formatUserError(action: string, err: unknown, hint?: string): string {
  const detail = formatErrorDetail(err);
  const base = detail.cause
    ? `${action}: ${detail.message} (caused by: ${detail.cause})`
    : `${action}: ${detail.message}`;
  return hint ? `${base}\n\n${hint}` : base;
}

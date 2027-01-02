import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { t } from "../../i18n";
import {
  getConsoleLogsSnapshot,
  serializeConsoleLogs,
  subscribeToConsoleLogs,
  type ConsoleEntry,
} from "../../utils/appConsole";
import Dropdown, { type DropdownOption } from "../common/Dropdown";
import Tooltip from "../common/Tooltip";
import { useDiscordRPCStatus } from "../../hooks/useDiscordRPC";
import { useEventsStore } from "../../stores/eventsStore";
import { FaBug, FaCommentDots, FaPaperPlane, FaSpinner, FaFileVideo, FaDesktop, FaImage, FaDiscord, FaGithub, FaInfoCircle, FaMicrochip } from '../icons/animated';

type ReportMode = "bug" | "feature";

const ENABLE_SUBMIT_COOLDOWN = false;
const BUG_REPORT_COOLDOWN_MS = 60 * 60 * 1000;
const BUG_REPORT_COOLDOWN_STORAGE_KEY = "amverge_bug_report_last_submitted_at";
const MAX_SCREENSHOT_COUNT = 5;
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_SCREENSHOT_BYTES = 18 * 1024 * 1024;

const JSON_SECRET_KEY =
  "authorization|x-amverge-api-key|x-amverge-signature|session_?token|access_?token|refresh_?token|signing_?secret|client_?secret|private_?key|api[_-]?key|password|passwd|secret|token";
const JSON_ESCAPED_SECRET_RE = new RegExp(
  `(\\\\"(?:${JSON_SECRET_KEY})\\\\"\\s*:\\s*\\\\")(?:(Bearer|Basic|Token)[ \\t]+)?([^"\\\\\\r\\n]*(?:(?:\\\\\\\\\\\\\\\\|\\\\\\\\\\\\"|\\\\\\\\[^"\\\\\\r\\n]|\\\\[^"\\\\\\r\\n])[^"\\\\\\r\\n]*)*)(\\\\")?`,
  "gi"
);
const JSON_DOUBLE_SECRET_RE = new RegExp(
  `(["'](?:${JSON_SECRET_KEY})["']\\s*:\\s*")(?:(Bearer|Basic|Token)[ \\t]+)?([^"\\\\\\r\\n]*(?:\\\\[^\\r\\n][^"\\\\\\r\\n]*)*)(")?`,
  "gi"
);
const JSON_SINGLE_SECRET_RE = new RegExp(
  `(["'](?:${JSON_SECRET_KEY})["']\\s*:\\s*')(?:(Bearer|Basic|Token)[ \\t]+)?([^'\\\\\\r\\n]*(?:\\\\[^\\r\\n][^'\\\\\\r\\n]*)*)(')?`,
  "gi"
);
const QUOTED_PATH_ROOT = String.raw`(?:file:\/\/(?:localhost)?\/(?:[A-Za-z]:[\\/]|\/)?|\\\\[A-Za-z0-9._-]+\\|[A-Za-z]:(?:\\|\/(?!\/))|\/(?:Users|home|Volumes|mnt|media)\/)`;
const QUOTED_ESCAPED_PATH_RE = new RegExp(
  `(\\\\")${QUOTED_PATH_ROOT}([^"\\\\\\r\\n\\t]*(?:(?:\\\\\\\\\\\\\\\\|\\\\\\\\\\\\"|\\\\\\\\[^"\\\\\\r\\n\\t]|\\\\[^"\\\\\\r\\n\\t])[^"\\\\\\r\\n\\t]*)*)(\\\\")?`,
  "gi"
);
const QUOTED_DOUBLE_PATH_RE = new RegExp(`(")${QUOTED_PATH_ROOT}([^"\\r\\n\\t]+)(")?`, "gi");
const QUOTED_SINGLE_PATH_RE = new RegExp(`(')${QUOTED_PATH_ROOT}([^'\\r\\n\\t]+)(')?`, "gi");
const UNQUOTED_PATH_BODY = String.raw`(?:[^\r\n\t"'<>|)\]},;\[]|\[[^\r\n\t"'<>|\[\]]*\])+`;
const FILE_URI_PATH_RE = new RegExp(
  String.raw`file:\/\/(?:localhost)?\/(?:[A-Za-z]:[\\/]|\/)?` + UNQUOTED_PATH_BODY,
  "gi"
);
const UNC_PATH_RE = new RegExp(String.raw`\\\\[A-Za-z0-9._-]+\\` + UNQUOTED_PATH_BODY, "g");
const WIN_DRIVE_PATH_RE = new RegExp(
  String.raw`(^|[^A-Za-z0-9_])([A-Za-z]:(?:\\|\/(?!\/))` + UNQUOTED_PATH_BODY + ")",
  "g"
);
const UNIX_ROOT_PATH_RE = new RegExp(
  String.raw`(^|[\s"'(\[{=:,])(\/(?:Users|home|Volumes|mnt|media)\/` + UNQUOTED_PATH_BODY + ")",
  "gi"
);

// single-pass linear url userinfo scrub running before kv/token rules with local @ tracking
function redactUrlCredentials(input: string): string {
  if (!input.includes("://") || !input.includes("@")) return input;

  const len = input.length;
  let out = "";
  let last = 0;
  let search = 0;

  while (search < len) {
    const sep = input.indexOf("://", search);
    if (sep === -1) break;
    const authStart = sep + 3;
    search = authStart;

    let schemeStart = sep;
    const schemeFloor = Math.max(last, sep - 32);
    while (schemeStart > schemeFloor && /[A-Za-z0-9+.-]/.test(input[schemeStart - 1])) {
      schemeStart -= 1;
    }
    if (schemeStart === sep || !/[A-Za-z]/.test(input[schemeStart])) continue;
    if (schemeStart > 0 && /[\p{L}\p{N}_]/u.test(input[schemeStart - 1])) continue;

    const openedBySingleQuote = schemeStart > 0 && input[schemeStart - 1] === "'";
    let p = authStart;
    let parenDepth = 0;
    let lastAt = -1;
    while (p < len) {
      const ch = input[p];
      if (/[\s"`<>[\]{}|/?#\\]/.test(ch)) break;
      if (openedBySingleQuote && ch === "'") break;
      if (ch === "(") {
        parenDepth += 1;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (ch === "@") {
        lastAt = p;
      }
      p += 1;
    }
    search = p;

    if (lastAt <= authStart) continue;
    const hostStart = lastAt + 1;
    if (hostStart >= len || !/[A-Za-z0-9\[]/.test(input[hostStart])) continue;

    out += input.slice(last, authStart) + "[REDACTED_SECRET]";
    last = lastAt;
  }

  return last === 0 ? input : out + input.slice(last);
}

// validate ipv6 literals without matching timestamps (12:34:56) or hex-only scoped ids (db::add)
function isValidIpv6(core: string): boolean {
  const colonCount = (core.match(/:/g) ?? []).length;
  if (colonCount < 2 || (colonCount < 3 && !/\d/.test(core))) return false;
  const halves = core.split("::");
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const groups = [...left, ...right];
  if (halves.length === 1 ? groups.length !== 8 : groups.length > 7) return false;
  return groups.every((g) => /^[0-9A-Fa-f]{1,4}$/.test(g));
}

export function redactBugReportLogs(serialized: string): string {
  if (!serialized) return "";

  const redactJsonValue = (
    full: string,
    prefix: string,
    scheme: string | undefined,
    value: string,
    suffix: string | undefined
  ) => (value ? `${prefix}${scheme ? `${scheme} ` : ""}[REDACTED_SECRET]${suffix ?? ""}` : full);
  const redactQuotedPath = (
    full: string,
    open: string,
    body: string,
    close: string | undefined
  ) => (body ? `${open}[REDACTED_PATH]${close ?? ""}` : full);

  return redactUrlCredentials(serialized)
    .replace(JSON_ESCAPED_SECRET_RE, redactJsonValue)
    .replace(JSON_DOUBLE_SECRET_RE, redactJsonValue)
    .replace(JSON_SINGLE_SECRET_RE, redactJsonValue)
    .replace(
      /\b(Authorization:[ \t]*(?:(?:Bearer|Basic|Token)[ \t]+)?|Bearer[ \t]+|x-amverge-api-key:[ \t]*|x-amverge-signature:[ \t]*|(?:session_?token|access_?token|refresh_?token|signing_?secret|client_?secret|private_?key|api[_-]?key|token|secret|password|passwd)=[ \t]*)(?:\[REDACTED_SECRET\]|[^\s"'`,;)\]}]+)/gi,
      "$1[REDACTED_SECRET]"
    )
    .replace(/\b(?:sk-|ghp_|gho_|xoxb-|xoxp-|eyJ)[A-Za-z0-9._-]{10,}\b/g, "[REDACTED_SECRET]")
    .replace(QUOTED_ESCAPED_PATH_RE, redactQuotedPath)
    .replace(QUOTED_DOUBLE_PATH_RE, redactQuotedPath)
    .replace(QUOTED_SINGLE_PATH_RE, redactQuotedPath)
    .replace(FILE_URI_PATH_RE, "[REDACTED_PATH]")
    .replace(UNC_PATH_RE, "[REDACTED_PATH]")
    .replace(WIN_DRIVE_PATH_RE, "$1[REDACTED_PATH]")
    .replace(UNIX_ROOT_PATH_RE, "$1[REDACTED_PATH]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]")
    .replace(
      /(^|[^A-Za-z0-9_:])([0-9A-Fa-f:]{2,39})(?:%[A-Za-z0-9_.-]+)?(?![A-Za-z0-9_:])/g,
      (full, prefix: string, core: string) => (isValidIpv6(core) ? `${prefix}[REDACTED_IP]` : full)
    );
}

// values are sent to the backend as-is; only labels are translated
function getBugTypeOptions(): DropdownOption<string>[] {
  return [
    {
      value: "Issue with video",
      label: t("menu:bugReport.types.video"),
      description: t("menu:bugReport.types.videoDesc"),
    },
    {
      value: "Issue with app",
      label: t("menu:bugReport.types.app"),
      description: t("menu:bugReport.types.appDesc"),
    },
    {
      value: "Feature request",
      label: t("menu:bugReport.types.feature"),
      description: t("menu:bugReport.types.featureDesc"),
    },
  ];
}

function readLastSubmittedAt(): number | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(BUG_REPORT_COOLDOWN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function formatCooldown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

async function fileToBase64Data(file: File): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error(`Failed to read ${file.name}`));
        return;
      }

      const commaIndex = result.indexOf(",");
      if (commaIndex === -1) {
        reject(new Error(`Invalid data URL for ${file.name}`));
        return;
      }

      resolve(result.slice(commaIndex + 1));
    };

    reader.onerror = () => {
      reject(reader.error ?? new Error(`Failed to read ${file.name}`));
    };

    reader.readAsDataURL(file);
  });
}

type ScreenshotAttachment = {
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
};

type BugReportRequest = {
  bugType: string;
  issueText: string;
  pcSpecs?: string | null;
  contact?: string | null;
  videoReference?: string | null;
  screenshotNames: string[];
  screenshots: ScreenshotAttachment[];
  consoleLogs: string;
  consoleLogCount: number;
  redactionApplied: boolean;
};

type BugReportResponse = {
  ok: boolean;
  message: string;
  reportId?: string;
};

type AutofillButtonProps = {
  icon: ReactNode;
  label: string;
  tooltip: string;
  onClick: () => void;
  disabled?: boolean;
  /** `discord` tints the hover with the brand colour */
  variant?: "discord";
};

/** the "fill this field for me" button that rides on a field's label line */
function AutofillButton({
  icon,
  label,
  tooltip,
  onClick,
  disabled,
  variant,
}: AutofillButtonProps) {
  return (
    // 420: the default cap wraps both of these hints onto a second line
    <Tooltip placement="top-end" maxWidth={420} content={tooltip}>
      <button
        type="button"
        className={`bugreport-autofill-btn${variant ? ` ${variant}` : ""}`}
        onClick={onClick}
        disabled={disabled}
      >
        {icon}
        {label}
      </button>
    </Tooltip>
  );
}

export default function BugReport() {
  const { t } = useTranslation("menu");
  const [mode, setMode] = useState<ReportMode>("bug");
  const [bugType, setBugType] = useState("Issue with video");
  const [ideaTitle, setIdeaTitle] = useState("");
  const [issueText, setIssueText] = useState("");
  const [PCSpecs, setPCSpecs] = useState("");
  const [contact, setContact] = useState("");
  const [screenShots, setScreenshots] = useState<FileList | null>(null);
  const [videoReference, setVideoReference] = useState("");
  const [logs, setLogs] = useState<ConsoleEntry[]>(() => getConsoleLogsSnapshot());
  const [isDetectingSpecs, setIsDetectingSpecs] = useState(false);
  const [specsError, setSpecsError] = useState<string | null>(null);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [lastSubmittedAt, setLastSubmittedAt] = useState<number | null>(() =>
    readLastSubmittedAt()
  );
  const [nowTs, setNowTs] = useState(() => Date.now());
  const discordStatus = useDiscordRPCStatus();
  // the community events account, a real identity, preferred over rich presence
  const eventsProfile = useEventsStore((state) => state.profile);

  // the handle, which can be searched for, not the display name
  const discordUser =
    eventsProfile?.username ?? discordStatus?.user_handle ?? discordStatus?.user ?? null;
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);
  const issueTextRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    return subscribeToConsoleLogs(setLogs);
  }, []);

  useEffect(() => {
    if (!ENABLE_SUBMIT_COOLDOWN || !lastSubmittedAt) return;

    const interval = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [lastSubmittedAt]);

  const redactedConsoleLogs = useMemo(() => {
    const serialized = serializeConsoleLogs(logs);
    return redactBugReportLogs(serialized);
  }, [logs]);

  const cooldownRemainingMs = useMemo(() => {
    if (!ENABLE_SUBMIT_COOLDOWN || !lastSubmittedAt) return 0;
    return Math.max(0, lastSubmittedAt + BUG_REPORT_COOLDOWN_MS - nowTs);
  }, [lastSubmittedAt, nowTs]);

  const isCooldownActive = cooldownRemainingMs > 0;

  const screenshotLabel = useMemo(() => {
    const files = screenShots ? Array.from(screenShots) : [];
    if (files.length === 0) return t("bugReport.noScreenshot");
    if (files.length === 1) return files[0].name;
    return t("bugReport.screenshotsSelected", { count: files.length });
  }, [screenShots, t]);

  async function onAutoFillSpecs() {
    setSpecsError(null);

    try {
      setIsDetectingSpecs(true);
      const specs = await invoke<string>("detect_pc_specs");
      setPCSpecs(specs);
    } catch (err) {
      console.error(err);
      setSpecsError(t("bugReport.errors.specs"));
    } finally {
      setIsDetectingSpecs(false);
    }
  }

  function onFillDiscordContact() {
    if (!discordUser) {
      setContactError(t("bugReport.errors.discord"));
      return;
    }

    setContactError(null);
    setContact(discordUser);
  }

  function onSelectMode(nextMode: ReportMode) {
    if (nextMode === mode) return;
    setMode(nextMode);
    setSubmitError(null);
    setSubmitSuccess(null);
    setIssueError(null);
  }

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitError(null);
    setSubmitSuccess(null);
    setIssueError(null);

    const isFeature = mode === "feature";

    if (!issueText.trim()) {
      setIssueError(
        isFeature ? "Please describe your feature idea." : t("bugReport.errors.issueRequired")
      );
      issueTextRef.current?.focus();
      return;
    }

    if (isCooldownActive) {
      setSubmitError(
        t("bugReport.errors.cooldown", { time: formatCooldown(cooldownRemainingMs) })
      );
      return;
    }

    const screenshotFiles = screenShots ? Array.from(screenShots) : [];
    if (screenshotFiles.length > MAX_SCREENSHOT_COUNT) {
      setSubmitError(`You can attach up to ${MAX_SCREENSHOT_COUNT} screenshots.`);
      return;
    }

    if (screenshotFiles.some((file) => !file.type.startsWith("image/"))) {
      setSubmitError(t("bugReport.errors.imagesOnly"));
      return;
    }

    const totalScreenshotBytes = screenshotFiles.reduce((sum, file) => sum + file.size, 0);
    if (
      screenshotFiles.some((file) => file.size > MAX_SCREENSHOT_BYTES) ||
      totalScreenshotBytes > MAX_TOTAL_SCREENSHOT_BYTES
    ) {
      setSubmitError(t("bugReport.errors.tooLarge"));
      return;
    }

    const screenshotPayload = await Promise.all(
      screenshotFiles.map(async (file) => {
        const safeName = file.name.split(/[\\/]/).filter(Boolean).pop() || "screenshot";
        return {
          name: safeName,
          mimeType: file.type || "application/octet-stream",
          sizeBytes: file.size,
          dataBase64: await fileToBase64Data(file),
        };
      })
    );

    const trimmedTitle = ideaTitle.trim();
    const trimmedBody = issueText.trim();
    const formattedIssueText =
      isFeature && trimmedTitle ? `[${trimmedTitle}]\n\n${trimmedBody}` : trimmedBody;

    const request: BugReportRequest = isFeature
      ? {
          bugType: "feature_request",
          issueText: formattedIssueText,
          pcSpecs: null,
          contact: contact.trim() || null,
          videoReference: null,
          screenshotNames: screenshotPayload.map((file) => file.name),
          screenshots: screenshotPayload,
          consoleLogs: "Not attached (feature request)",
          consoleLogCount: 0,
          redactionApplied: true,
        }
      : {
          bugType,
          issueText: formattedIssueText,
          pcSpecs: PCSpecs.trim() || null,
          contact: contact.trim() || null,
          videoReference: videoReference.trim() || null,
          screenshotNames: screenshotPayload.map((file) => file.name),
          screenshots: screenshotPayload,
          consoleLogs: redactedConsoleLogs,
          consoleLogCount: logs.length,
          redactionApplied: true,
        };

    try {
      setIsSubmitting(true);
      const res = await invoke<BugReportResponse>("submit_bug_report", { request });
      if (!res.ok) {
        setSubmitError(res.message || t("bugReport.errors.submitFailed"));
        return;
      }

      setSubmitSuccess(
        res.message ||
          (isFeature ? "Feature idea submitted. Thanks for sharing!" : t("bugReport.success"))
      );
      setIdeaTitle("");
      setIssueText("");
      setIssueError(null);
      setPCSpecs("");
      setContact("");
      setContactError(null);
      setScreenshots(null);
      if (screenshotInputRef.current) {
        screenshotInputRef.current.value = "";
      }
      setVideoReference("");
      if (ENABLE_SUBMIT_COOLDOWN) {
        const submittedAt = Date.now();
        setLastSubmittedAt(submittedAt);
        setNowTs(submittedAt);
        try {
          window.localStorage.setItem(
            BUG_REPORT_COOLDOWN_STORAGE_KEY,
            submittedAt.toString()
          );
        } catch {
        }
      }
    } catch (err) {
      console.error(err);
      setSubmitError(t("bugReport.errors.submitRetry"));
    } finally {
      setIsSubmitting(false);
    }
  }

  const isFeature = mode === "feature";

  return (
    <section className="panel menu-panel bugreport-panel">
      <div className="bugreport-hero">
        <h2 className="about-hero-title">
          {isFeature ? "Feature Idea" : t("bugReport.title")}
        </h2>
        <p className="about-hero-subtitle">
          {isFeature
            ? "Share a feature or workflow improvement you would like to see in AMVerge."
            : t("bugReport.subtitle")}
        </p>
        <div className="bugreport-mode-switcher" role="tablist" aria-label="Report type">
          <button
            type="button"
            role="tab"
            aria-selected={!isFeature}
            className={`bugreport-mode-pill${!isFeature ? " active" : ""}`}
            onClick={() => onSelectMode("bug")}
          >
            <FaBug />
            <span>Bug Report</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isFeature}
            className={`bugreport-mode-pill${isFeature ? " active" : ""}`}
            onClick={() => onSelectMode("feature")}
          >
            <FaCommentDots />
            <span>Feature Idea</span>
          </button>
        </div>
      </div>

      <div className="bugreport-alt-banner">
        <div className="bugreport-alt-text">
          <FaInfoCircle className="bugreport-alt-icon" />
          <span>{t("bugReport.altText")}</span>
        </div>
        <div className="bugreport-alt-buttons">
          <button
            type="button"
            className="bugreport-alt-btn discord"
            onClick={() => void open("https://discord.gg/bmXjTgsAaN")}
          >
            <FaDiscord style={{ marginRight: 6, fontSize: "0.95rem" }} />
            {t("bugReport.discordCommunity")}
          </button>
          <button
            type="button"
            className="bugreport-alt-btn github"
            onClick={() => void open("https://github.com/AMVerge-team/AMVerge/issues")}
          >
            <FaGithub style={{ marginRight: 6, fontSize: "0.95rem" }} />
            {t("bugReport.githubIssues")}
          </button>
        </div>
      </div>

      {/* noValidate: the browser's own "field required" bubble is written in the
          system's language, which pops French wording into an English app. We
          check the fields ourselves and say it in our own words. */}
      <form onSubmit={onSubmit} className="bugreport-grid" noValidate>
        {/* Left Column Card: Issue Description or Feature Idea */}
        <div className="about-card bugreport-card-main">
          <div className="about-card-header">
            <span className="about-card-icon">
              {isFeature ? <FaCommentDots /> : <FaBug />}
            </span>
            <h4>{isFeature ? "Idea Details" : t("bugReport.details")}</h4>
          </div>

          {isFeature ? (
            <div className="bugreport-field">
              <label htmlFor="idea-title" className="bugreport-label">
                Idea Title
              </label>
              <input
                id="idea-title"
                type="text"
                value={ideaTitle}
                placeholder="Short summary of your idea (optional)"
                onChange={(e) => setIdeaTitle(e.target.value)}
              />
            </div>
          ) : (
            <div className="bugreport-field">
              <label className="bugreport-label">{t("bugReport.bugType")}</label>
              <Dropdown
                options={getBugTypeOptions()}
                value={bugType}
                onChange={setBugType}
                className="bugreport-dropdown"
                showTriggerDescription={false}
              />
            </div>
          )}

          <div className="bugreport-field flex-grow">
            <label htmlFor="issue-text" className="bugreport-label">
              {isFeature ? "What would you like to see?" : t("bugReport.description")}{" "}
              <span className="required-star">*</span>
            </label>
            <textarea
              id="issue-text"
              ref={issueTextRef}
              rows={6}
              value={issueText}
              placeholder={
                isFeature
                  ? "Describe the feature, how it helps your editing workflow, and any useful details..."
                  : t("bugReport.descriptionPlaceholder")
              }
              onChange={(e) => {
                setIssueText(e.target.value);
                if (issueError) setIssueError(null);
              }}
              aria-required="true"
              aria-invalid={issueError ? "true" : undefined}
            />
            {issueError && <p className="bugreport-field-error">{issueError}</p>}
          </div>
        </div>

        {/* Right Column Cards: Context & Attachments */}
        <div className="bugreport-side-col">
          {/* Card: Video Reference (Bug Report only) */}
          {!isFeature && (
            <div className="about-card">
              <div className="about-card-header">
                <span className="about-card-icon">
                  <FaFileVideo />
                </span>
                <h4>{t("bugReport.recording")}</h4>
              </div>
              <div className="bugreport-field">
                <input
                  id="video-reference"
                  type="text"
                  value={videoReference}
                  placeholder={t("bugReport.recordingPlaceholder")}
                  onChange={(e) => setVideoReference(e.target.value)}
                />
              </div>
            </div>
          )}

          {/* Card: Specs & Contact (Contact only in Feature Idea mode) */}
          <div className="about-card">
            <div className="about-card-header">
              <span className="about-card-icon">
                {isFeature ? <FaDiscord /> : <FaDesktop />}
              </span>
              <h4>{isFeature ? "Discord / Contact" : t("bugReport.systemContact")}</h4>
            </div>
            {!isFeature && (
              <div className="bugreport-field">
                <div className="bugreport-label-row">
                  <label htmlFor="pc-specs" className="bugreport-label">
                    {t("bugReport.pcSpecs")}
                  </label>
                  <AutofillButton
                    icon={isDetectingSpecs ? <FaSpinner className="spin" /> : <FaMicrochip />}
                    label={isDetectingSpecs ? t("bugReport.readingSpecs") : t("bugReport.fillSpecs")}
                    tooltip={t("bugReport.fillSpecsTooltip")}
                    onClick={() => void onAutoFillSpecs()}
                    disabled={isDetectingSpecs}
                  />
                </div>
                <input
                  id="pc-specs"
                  type="text"
                  value={PCSpecs}
                  placeholder={t("bugReport.pcSpecsPlaceholder")}
                  onChange={(e) => setPCSpecs(e.target.value)}
                />
                {specsError && <p className="bugreport-field-error">{specsError}</p>}
              </div>
            )}

            <div className="bugreport-field">
              <div className="bugreport-label-row">
                <label htmlFor="contact" className="bugreport-label">
                  {t("bugReport.contact")}
                </label>
                <AutofillButton
                  icon={<FaDiscord />}
                  label={t("bugReport.fillDiscord")}
                  tooltip={
                    discordUser
                      ? t("bugReport.fillDiscordTooltip")
                      : t("bugReport.fillDiscordUnavailable")
                  }
                  onClick={onFillDiscordContact}
                  variant="discord"
                />
              </div>
              <input
                id="contact"
                type="text"
                value={contact}
                placeholder={t("bugReport.contactPlaceholder")}
                onChange={(e) => {
                  setContact(e.target.value);
                  if (contactError) setContactError(null);
                }}
              />
              {contactError && <p className="bugreport-field-error">{contactError}</p>}
            </div>
          </div>

          {/* Card: Screenshots & Submit */}
          <div className="about-card">
            <div className="about-card-header">
              <span className="about-card-icon">
                <FaImage />
              </span>
              <h4>{t("bugReport.screenshotsSubmit")}</h4>
            </div>
            <div className="bugreport-field">
              {/* The native file input labels itself in the system's language,
                  which leaves French wording in an English app. Our own button
                  drives the hidden input instead. */}
              <div className="bugreport-file-row">
                <button
                  type="button"
                  className="bugreport-file-btn"
                  onClick={() => screenshotInputRef.current?.click()}
                >
                  <FaImage />
                  {t("bugReport.chooseScreenshots")}
                </button>
                <Tooltip content={screenShots?.length ? screenshotLabel : ""}>
                  <span className="bugreport-file-status">{screenshotLabel}</span>
                </Tooltip>
              </div>
              <input
                id="screenshots"
                ref={screenshotInputRef}
                className="bugreport-file-input"
                type="file"
                multiple
                accept="image/*"
                onChange={(e) => setScreenshots(e.target.files)}
              />
            </div>

            {submitError && <div className="bugreport-alert error">{submitError}</div>}
            {submitSuccess && <div className="bugreport-alert success">{submitSuccess}</div>}

            <button
              type="submit"
              className="bugreport-submit-btn"
              disabled={isSubmitting || isCooldownActive}
            >
              {isSubmitting ? (
                <>
                  <FaSpinner className="spin" style={{ marginRight: 8 }} />
                  {isFeature ? "Submitting..." : t("bugReport.submitting")}
                </>
              ) : (
                <>
                  <FaPaperPlane style={{ marginRight: 8 }} />
                  {isFeature ? "Submit Feature Idea" : t("bugReport.submit")}
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}
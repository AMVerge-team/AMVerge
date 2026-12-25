import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FaHeart, FaGithub, FaCodeBranch, FaGlobe } from "../icons/animated";
import { logScopedError } from "../../utils/errorHandling";
import { openSafeExternalUrl, parseSafeHttpsUrl } from "../../utils/safeUrl";

type GithubContributor = {
  login: string;
  avatarUrl: string;
  htmlUrl: string;
  contributions: number;
};

type TranslatorCredit = {
  name: string;
  avatarUrl: string | null;
  linesTranslated: number;
  locales: string[];
};

const EXCLUDED_LOGINS = new Set(["0xkhaosoccured"]);
const MAX_VISIBLE_TRANSLATORS = 8;
const KEEP_REGION_LOCALES = new Set(["pt-br", "zh-cn", "zh-tw"]);

let contributorsCache: Promise<GithubContributor[]> | null = null;
let translatorsCache: Promise<TranslatorCredit[]> | null = null;

function loadContributors(): Promise<GithubContributor[]> {
  if (!contributorsCache) {
    contributorsCache = invoke<GithubContributor[]>("fetch_github_contributors")
      .then((list) =>
        list.filter(
          (c) =>
            !c.login.endsWith("[bot]") &&
            !EXCLUDED_LOGINS.has(c.login.toLowerCase()),
        ),
      )
      .catch((err) => {
        // drop failed promise so reopening credits retries later
        contributorsCache = null;
        throw err;
      });
  }
  return contributorsCache;
}

function loadTranslators(): Promise<TranslatorCredit[]> {
  if (!translatorsCache) {
    translatorsCache = invoke<TranslatorCredit[]>("fetch_translation_credits").catch((err) => {
      translatorsCache = null;
      throw err;
    });
  }
  return translatorsCache;
}

function formatLocaleCode(locale: string): string {
  const trimmed = locale.trim();
  const lower = trimmed.toLowerCase();
  if (KEEP_REGION_LOCALES.has(lower)) {
    const [lang, region] = lower.split("-");
    return `${lang}-${region.toUpperCase()}`;
  }
  const [lang] = trimmed.split(/[-_]/);
  return (lang || trimmed).toUpperCase();
}

function formatLinesCount(count: number): string {
  if (count >= 1000) {
    const k = count / 1000;
    return `${k >= 10 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(count);
}

export default function Credits() {
  const { t } = useTranslation("menu");
  const [contributors, setContributors] = useState<GithubContributor[] | null>(null);
  const [error, setError] = useState(false);
  const [translators, setTranslators] = useState<TranslatorCredit[]>([]);
  const [showAllTranslators, setShowAllTranslators] = useState(false);

  useEffect(() => {
    let active = true;
    loadContributors()
      .then((list) => {
        if (active) setContributors(list);
      })
      .catch((err) => {
        logScopedError("Credits.tsx:loadContributors", err, { level: "warn" });
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadTranslators()
      .then((list) => {
        if (active) setTranslators(list);
      })
      .catch((err) => {
        logScopedError("Credits.tsx:loadTranslators", err, { level: "warn" });
      });
    return () => {
      active = false;
    };
  }, []);

  const visibleTranslators = showAllTranslators
    ? translators
    : translators.slice(0, MAX_VISIBLE_TRANSLATORS);
  const hiddenTranslatorCount = Math.max(0, translators.length - MAX_VISIBLE_TRANSLATORS);

  return (
    <div className="panel menu-panel credits-panel">
      <div className="credits-hero">
        <h2 className="about-hero-title">{t("menu:credits.title")}</h2>
        <p className="about-hero-subtitle">
          {t("credits.subtitle")}
        </p>
      </div>

      <div className="credits-grid">
        <div className="about-card credits-card">
          <div className="about-card-header">
            <span className="about-card-icon"><FaCodeBranch /></span>
            <h4>{t("menu:credits.contributors")}</h4>
          </div>
          {error ? (
            <p className="about-card-text">
              {t("release202:contributorsFailed")}{" "}
              <button
                type="button"
                className="info-tour-link"
                onClick={() => void openSafeExternalUrl("https://github.com/AMVerge-team/AMVerge/graphs/contributors")}
              >
                {t("menu:about.community.github")}</button>
              .
            </p>
          ) : contributors === null ? (
            <p className="about-card-text">{t("release202:contributorsLoading")}</p>
          ) : (
            <div className="credits-team-grid">
              {contributors.map((member) => {
                const safeAvatarUrl = parseSafeHttpsUrl(member.avatarUrl);
                return (
                <div
                  key={member.login}
                  className="credits-member-card"
                  onClick={() => void openSafeExternalUrl(member.htmlUrl, ["github.com"])}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void openSafeExternalUrl(member.htmlUrl, ["github.com"]);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                >
                  {safeAvatarUrl && (
                    <img
                      className="member-avatar"
                      src={safeAvatarUrl}
                      alt={member.login}
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  )}
                  <div className="member-info">
                    <span className="member-name">{member.login}</span>
                    <span className="member-role">
                      {t("release202:commits", { count: member.contributions })}
                    </span>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="about-card credits-card">
          <div className="about-card-header">
            <span className="about-card-icon"><FaHeart /></span>
            <h4>{t("credits.contribute")}</h4>
          </div>
          <p className="about-card-text">
            {t("credits.contributeText")}
          </p>
          <div className="about-links-group" style={{ marginTop: "auto" }}>
            <button
              className="about-link-btn github"
              onClick={(e) => {
                e.preventDefault();
                void openSafeExternalUrl("https://github.com/AMVerge-team/AMVerge");
              }}
            >
              <FaGithub style={{ marginRight: 8, fontSize: "1.1rem" }} />
              {t("menu:credits.contributeGithub")}</button>
          </div>
        </div>
      </div>

      {translators.length > 0 && (
        <div className="about-card credits-card credits-translators-card">
          <div className="about-card-header credits-translators-header">
            <span className="about-card-icon"><FaGlobe /></span>
            <h4>{t("credits.translators")}</h4>
            <button
              type="button"
              className="credits-translators-link"
              onClick={() => void openSafeExternalUrl("https://amverge.app/translate")}
            >
              {t("credits.helpTranslate")}
            </button>
          </div>
          <div className="credits-translators-list">
            {visibleTranslators.map((translator) => {
              const localeLabel = Array.from(
                new Set(translator.locales.map(formatLocaleCode)),
              ).join(", ");
              const linesLabel =
                translator.linesTranslated >= 1000
                  ? t("credits.translatorLinesCompact", {
                      count: formatLinesCount(translator.linesTranslated),
                    })
                  : t("credits.translatorLines", {
                      count: translator.linesTranslated,
                    });
              const meta = localeLabel ? `${localeLabel} · ${linesLabel}` : linesLabel;

              const safeTranslatorAvatar = parseSafeHttpsUrl(translator.avatarUrl);
              return (
                <div key={translator.name} className="credits-translator-pill">
                  {safeTranslatorAvatar && (
                    <img
                      className="translator-avatar"
                      src={safeTranslatorAvatar}
                      alt={translator.name}
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  )}
                  <span className="translator-name">{translator.name}</span>
                  <span className="translator-meta">{meta}</span>
                </div>
              );
            })}
            {hiddenTranslatorCount > 0 && (
              <button
                type="button"
                className="credits-translator-pill credits-translator-toggle"
                onClick={() => setShowAllTranslators((prev) => !prev)}
              >
                {showAllTranslators
                  ? t("credits.translatorsLess")
                  : t("credits.translatorsMore", { count: hiddenTranslatorCount })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

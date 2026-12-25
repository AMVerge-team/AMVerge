import { describe, expect, it } from "vitest";
import tauriConf from "../../src-tauri/tauri.conf.json";
import i18n, {
  NAMESPACES,
  SUPPORTED_LANGUAGES,
  applyLanguage,
  collectResources,
  hasLocaleLoader,
  initI18n,
  needsCjkFont,
  waitForI18n,
} from "../i18n";

describe("lazy i18n loading & CJK font gating", () => {
  it("eagerly bundles only English resources and provides lazy loaders for all supported languages", () => {
    const eager = collectResources();
    expect(Object.keys(eager)).toEqual(["en"]);
    expect(NAMESPACES.length).toBeGreaterThan(0);

    expect(SUPPORTED_LANGUAGES).toContain("ru-RU");
    for (const lang of SUPPORTED_LANGUAGES) {
      expect(hasLocaleLoader(lang)).toBe(true);
    }
  });

  it("gates CJK variable font loading to CJK languages only", () => {
    expect(needsCjkFont("zh-CN")).toBe(true);
    expect(needsCjkFont("zh-TW")).toBe(true);
    expect(needsCjkFont("ja-JP")).toBe(true);
    expect(needsCjkFont("ko-KR")).toBe(true);

    expect(needsCjkFont("en")).toBe(false);
    expect(needsCjkFont("fr-FR")).toBe(false);
    expect(needsCjkFont("ro-RO")).toBe(false);
    expect(needsCjkFont("ru-RU")).toBe(false);
  });

  it("loads non-English locales on demand and updates i18next translations cleanly", async () => {
    initI18n();
    await waitForI18n();

    const enClose = i18n.t("common:close");
    expect(enClose).toBeTruthy();

    await applyLanguage("fr-FR");
    expect(i18n.language).toBe("fr-FR");
    expect(i18n.hasResourceBundle("fr-FR", "common")).toBe(true);
    const frClose = i18n.t("common:close");
    expect(frClose).toBeTruthy();
    expect(frClose).not.toBe(enClose);

    await applyLanguage("ro-RO");
    expect(i18n.language).toBe("ro-RO");
    expect(i18n.hasResourceBundle("ro-RO", "common")).toBe(true);

    expect(i18n.hasResourceBundle("ru-RU", "common")).toBe(false);
    await applyLanguage("ru-RU");
    expect(i18n.language).toBe("ru-RU");
    expect(i18n.hasResourceBundle("ru-RU", "common")).toBe(true);
    const ruClose = i18n.t("common:close");
    expect(ruClose).toBeTruthy();
    expect(ruClose).not.toBe(enClose);
    expect(i18n.t("common:language.ru-RU")).toBe("Русский");

    // Rapid language switches settle on the latest request without stale overwrite
    const staleSwitch = applyLanguage("fr-FR");
    const finalSwitch = applyLanguage("en");
    await Promise.all([staleSwitch, finalSwitch]);
    expect(i18n.language).toBe("en");
  });
});

describe("tauri.conf.json security policy invariants", () => {
  it("declares strict CSP directives and enables requireLiteralLeadingDot on assetProtocol", () => {
    const csp = tauriConf.app.security.csp;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("https://api.amverge.app");
    expect(csp).toContain("https://api.github.com");
    expect(csp).toContain("https://api.imgur.com");
    expect(csp).toContain("https://tsukyio.com");
    expect(csp).toContain("https://www.youtube-nocookie.com");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("frame-ancestors");

    const scope = tauriConf.app.security.assetProtocol.scope;
    expect(scope.requireLiteralLeadingDot).toBe(true);
    expect(scope.allow).toContain("$APPCACHE/**/*");
    expect(scope.allow).toContain("$TEMP/**/*");
  });
});

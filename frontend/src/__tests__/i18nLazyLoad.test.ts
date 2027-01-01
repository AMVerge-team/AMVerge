import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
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

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe("atomic i18n failure handling and stale-seq protection", () => {
  afterEach(() => {
    vi.doUnmock("../i18n/locales/ro-RO/common.json");
    vi.doUnmock("../i18n/locales/ru-RU/common.json");
    vi.doUnmock("@fontsource-variable/noto-sans-sc");
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";
  });

  it("keeps previous language in sync across UI, store, picker, storage, and <html lang> when target chunk fails", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    vi.doMock("../i18n/locales/ro-RO/common.json", () => {
      throw new Error("Simulated Romanian common chunk failure");
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      // Switch to French first
      const switchedToFrench = await i18nMod.useLanguageStore.getState().setPreference("fr-FR");
      expect(switchedToFrench).toBe(true);
      expect(i18nMod.default.language).toBe("fr-FR");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("fr-FR");
      expect(i18nMod.useLanguageStore.getState().language).toBe("fr-FR");
      expect(document.documentElement.lang).toBe("fr-FR");
      expect(i18nMod.readLanguagePreference()).toBe("fr-FR");

      await act(async () => {
        root.render(createElement(LanguagePicker));
      });
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Français");

      // Attempt to switch from French to Romanian while ro-RO/common.json fails
      const switchedToRomanian = await i18nMod.useLanguageStore.getState().setPreference("ro-RO");
      expect(switchedToRomanian).toBe(false);

      await act(async () => {
        await Promise.resolve();
      });

      // UI, store, picker, persisted preference, and <html lang> must all stay on French
      expect(i18nMod.default.language).toBe("fr-FR");
      expect(i18nMod.default.hasResourceBundle("ro-RO", "common")).toBe(false);
      expect(i18nMod.default.hasResourceBundle("ro-RO", "settings")).toBe(false);
      expect(i18nMod.useLanguageStore.getState().preference).toBe("fr-FR");
      expect(i18nMod.useLanguageStore.getState().language).toBe("fr-FR");
      expect(document.documentElement.lang).toBe("fr-FR");
      expect(i18nMod.readLanguagePreference()).toBe("fr-FR");
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Français");
      expect(container.querySelector(".dropdown-trigger")?.textContent).not.toContain("Română");

      // Warning accurately states we kept fr-FR instead of claiming fallback to English
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('keeping "fr-FR"'),
        expect.anything(),
      );
    } finally {
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("ignores a late failure from an earlier seq so it never undoes a newer selection", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    let releaseFailure!: () => void;
    const failureGate = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });

    vi.doMock("../i18n/locales/ro-RO/common.json", async () => {
      await failureGate;
      throw new Error("Late Romanian chunk failure");
    });
    vi.doMock("@fontsource-variable/noto-sans-sc", () => ({}));

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const i18nMod = await import("../i18n");
      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      expect(await i18nMod.useLanguageStore.getState().setPreference("fr-FR")).toBe(true);
      expect(i18nMod.default.language).toBe("fr-FR");

      // Kick off a slow failing switch to ro-RO, then immediately pick zh-CN
      const slowRoSwitch = i18nMod.useLanguageStore.getState().setPreference("ro-RO");
      const newerZhSwitch = i18nMod.useLanguageStore.getState().setPreference("zh-CN");

      expect(await newerZhSwitch).toBe(true);
      expect(i18nMod.default.language).toBe("zh-CN");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("zh-CN");
      expect(i18nMod.useLanguageStore.getState().language).toBe("zh-CN");
      expect(document.documentElement.lang).toBe("zh-CN");
      expect(i18nMod.readLanguagePreference()).toBe("zh-CN");

      // Now let the earlier ro-RO switch fail; it must NOT touch the newer zh-CN selection
      releaseFailure();
      expect(await slowRoSwitch).toBe(false);

      expect(i18nMod.default.language).toBe("zh-CN");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("zh-CN");
      expect(i18nMod.useLanguageStore.getState().language).toBe("zh-CN");
      expect(document.documentElement.lang).toBe("zh-CN");
      expect(i18nMod.readLanguagePreference()).toBe("zh-CN");
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("keeps startup fallback state consistent on English without clobbering saved preference when persisted locale chunk fails during initI18n", async () => {
    vi.resetModules();
    localStorage.setItem("amverge.language.v1", JSON.stringify({ preference: "ro-RO" }));
    document.documentElement.lang = "en";

    vi.doMock("../i18n/locales/ro-RO/common.json", () => {
      throw new Error("Startup Romanian chunk failure");
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      await act(async () => {
        root.render(createElement(LanguagePicker));
      });

      expect(i18nMod.default.language).toBe("en");
      expect(document.documentElement.lang).toBe("en");
      expect(i18nMod.useLanguageStore.getState().language).toBe("en");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("en");
      expect(localStorage.getItem("amverge.language.v1")).toBe(
        JSON.stringify({ preference: "ro-RO" }),
      );
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("English");
    } finally {
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('defaults legacy "system" storage preference to English and keeps English intact when switching to a failing locale', async () => {
    vi.resetModules();
    localStorage.setItem("amverge.language.v1", JSON.stringify({ preference: "system" }));
    document.documentElement.lang = "en";

    vi.doMock("../i18n/locales/ro-RO/common.json", () => {
      throw new Error("Simulated Romanian chunk failure after legacy system fallback");
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      expect(i18nMod.default.language).toBe("en");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("en");
      expect(i18nMod.useLanguageStore.getState().language).toBe("en");
      expect(document.documentElement.lang).toBe("en");
      expect(i18nMod.readLanguagePreference()).toBe("en");

      await act(async () => {
        root.render(createElement(LanguagePicker));
      });
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("English");

      const switched = await i18nMod.useLanguageStore.getState().setPreference("ro-RO");
      expect(switched).toBe(false);

      await act(async () => {
        await Promise.resolve();
      });

      expect(i18nMod.default.language).toBe("en");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("en");
      expect(i18nMod.useLanguageStore.getState().language).toBe("en");
      expect(document.documentElement.lang).toBe("en");
      expect(i18nMod.readLanguagePreference()).toBe("en");
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("English");
    } finally {
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("allows retrying a locale cleanly after a transient chunk load failure", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    let shouldFail = true;
    vi.doMock("../i18n/locales/ro-RO/common.json", async (importOriginal) => {
      if (shouldFail) {
        throw new Error("Transient Romanian chunk failure");
      }
      return importOriginal();
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const i18nMod = await import("../i18n");
      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      expect(await i18nMod.useLanguageStore.getState().setPreference("fr-FR")).toBe(true);
      expect(i18nMod.default.language).toBe("fr-FR");

      // First attempt fails and leaves French active without poisoning loadingLanguages
      expect(await i18nMod.useLanguageStore.getState().setPreference("ro-RO")).toBe(false);
      expect(i18nMod.default.language).toBe("fr-FR");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("fr-FR");
      expect(document.documentElement.lang).toBe("fr-FR");

      // Second attempt succeeds once the chunk becomes reachable
      shouldFail = false;
      expect(await i18nMod.useLanguageStore.getState().setPreference("ro-RO")).toBe(true);
      expect(i18nMod.default.language).toBe("ro-RO");
      expect(i18nMod.default.hasResourceBundle("ro-RO", "common")).toBe(true);
      expect(i18nMod.useLanguageStore.getState().preference).toBe("ro-RO");
      expect(i18nMod.useLanguageStore.getState().language).toBe("ro-RO");
      expect(document.documentElement.lang).toBe("ro-RO");
      expect(i18nMod.readLanguagePreference()).toBe("ro-RO");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("lazy-loads ru-RU cleanly and preserves atomic seq-guarded rollback on failure and retry", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    let mode: "fail" | "delayedFail" | "ok" = "fail";
    let releaseDelayedFail!: () => void;
    const delayedFailGate = new Promise<void>((resolve) => {
      releaseDelayedFail = resolve;
    });

    vi.doMock("../i18n/locales/ru-RU/common.json", async (importOriginal) => {
      if (mode === "fail") {
        throw new Error("Simulated Russian common chunk failure");
      }
      if (mode === "delayedFail") {
        await delayedFailGate;
        throw new Error("Late Russian common chunk failure");
      }
      return importOriginal();
    });
    const cjkFontLoader = vi.fn(() => ({}));
    vi.doMock("@fontsource-variable/noto-sans-sc", () => cjkFontLoader());

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      const enClose = i18nMod.t("common:close");
      expect(Object.keys(i18nMod.collectResources())).toEqual(["en"]);
      expect(i18nMod.default.hasResourceBundle("ru-RU", "common")).toBe(false);

      expect(await i18nMod.useLanguageStore.getState().setPreference("fr-FR")).toBe(true);
      await act(async () => {
        root.render(createElement(LanguagePicker));
      });
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Français");

      // Failed ru-RU load keeps fr-FR atomic across i18next, store, picker, storage, and <html lang>
      let switchedFailedRu = true;
      await act(async () => {
        switchedFailedRu = await i18nMod.useLanguageStore.getState().setPreference("ru-RU");
      });
      expect(switchedFailedRu).toBe(false);
      expect(i18nMod.default.language).toBe("fr-FR");
      expect(i18nMod.default.hasResourceBundle("ru-RU", "common")).toBe(false);
      expect(i18nMod.default.hasResourceBundle("ru-RU", "settings")).toBe(false);
      expect(i18nMod.useLanguageStore.getState().preference).toBe("fr-FR");
      expect(i18nMod.useLanguageStore.getState().language).toBe("fr-FR");
      expect(document.documentElement.lang).toBe("fr-FR");
      expect(i18nMod.readLanguagePreference()).toBe("fr-FR");
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Français");
      expect(container.querySelector(".dropdown-trigger")?.textContent).not.toContain("Русский");

      // Stale failing ru-RU switch never clobbers a newer switch to en
      warnSpy.mockClear();
      mode = "delayedFail";
      let staleRuResult = true;
      let newerEnResult = false;
      await act(async () => {
        const staleRuSwitch = i18nMod.useLanguageStore.getState().setPreference("ru-RU");
        const newerEnSwitch = i18nMod.useLanguageStore.getState().setPreference("en");
        newerEnResult = await newerEnSwitch;
        releaseDelayedFail();
        staleRuResult = await staleRuSwitch;
      });
      expect(newerEnResult).toBe(true);
      expect(staleRuResult).toBe(false);
      expect(i18nMod.default.language).toBe("en");
      expect(i18nMod.useLanguageStore.getState().preference).toBe("en");
      expect(document.documentElement.lang).toBe("en");
      expect(warnSpy).not.toHaveBeenCalled();

      // Once reachable, ru-RU lazy-loads cleanly and switches atomically without loading the CJK font
      mode = "ok";
      let switchedRu = false;
      await act(async () => {
        switchedRu = await i18nMod.useLanguageStore.getState().setPreference("ru-RU");
      });
      expect(switchedRu).toBe(true);
      expect(i18nMod.default.language).toBe("ru-RU");
      expect(i18nMod.default.hasResourceBundle("ru-RU", "common")).toBe(true);
      expect(i18nMod.default.hasResourceBundle("ru-RU", "settings")).toBe(true);
      expect(i18nMod.t("common:close")).toBeTruthy();
      expect(i18nMod.t("common:close")).not.toBe(enClose);
      expect(i18nMod.useLanguageStore.getState().preference).toBe("ru-RU");
      expect(i18nMod.useLanguageStore.getState().language).toBe("ru-RU");
      expect(document.documentElement.lang).toBe("ru-RU");
      expect(i18nMod.readLanguagePreference()).toBe("ru-RU");
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Русский");
      expect(cjkFontLoader).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe("LanguagePicker lazy CJK font loading", () => {
  afterEach(() => {
    vi.doUnmock("@fontsource-variable/noto-sans-sc");
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";
  });

  it("does not load the CJK font while closed and triggers ensureLocaleFont('zh-CN') once on open", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    const cjkFontLoader = vi.fn(() => ({}));
    vi.doMock("@fontsource-variable/noto-sans-sc", () => cjkFontLoader());

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      await act(async () => {
        root.render(createElement(LanguagePicker));
      });

      // Closed picker must not trigger CJK font loading
      expect(container.querySelector(".dropdown-menu")).toBeNull();
      expect(cjkFontLoader).not.toHaveBeenCalled();

      const trigger = container.querySelector<HTMLElement>(".dropdown-trigger");
      expect(trigger).not.toBeNull();

      // Opening the picker loads the CJK variable font once
      await act(async () => {
        trigger!.click();
        await vi.waitFor(() => {
          expect(cjkFontLoader).toHaveBeenCalledTimes(1);
        });
      });

      expect(container.querySelector(".dropdown-menu")?.textContent).toContain("简体中文");
      expect(container.querySelector(".dropdown-menu")?.textContent).toContain("Русский");

      // Closing and reopening (or calling ensureLocaleFont again) stays idempotent
      await act(async () => {
        trigger!.click();
      });
      expect(container.querySelector(".dropdown-menu")).toBeNull();

      await act(async () => {
        trigger!.click();
      });
      await i18nMod.ensureLocaleFont("zh-CN");
      expect(cjkFontLoader).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("keeps LanguagePicker functional without unhandled rejections if CJK font import fails", async () => {
    vi.resetModules();
    localStorage.clear();
    document.documentElement.lang = "en";

    const cjkFontLoader = vi.fn(() => {
      throw new Error("Simulated CJK font chunk failure");
    });
    vi.doMock("@fontsource-variable/noto-sans-sc", () => cjkFontLoader());

    const unhandledRejections: unknown[] = [];
    const onProcessRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    const onWindowRejection = (event: PromiseRejectionEvent) => {
      unhandledRejections.push(event.reason);
    };
    const nodeProcess = (
      globalThis as {
        process?: {
          on?: (event: string, listener: (reason: unknown) => void) => void;
          off?: (event: string, listener: (reason: unknown) => void) => void;
        };
      }
    ).process;
    nodeProcess?.on?.("unhandledRejection", onProcessRejection);
    window.addEventListener("unhandledrejection", onWindowRejection);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const i18nMod = await import("../i18n");
      const { default: LanguagePicker } = await import("../components/settings/general/LanguagePicker");

      i18nMod.initI18n();
      await i18nMod.waitForI18n();

      await act(async () => {
        root.render(createElement(LanguagePicker));
      });
      expect(cjkFontLoader).not.toHaveBeenCalled();

      const trigger = container.querySelector<HTMLElement>(".dropdown-trigger");
      expect(trigger).not.toBeNull();

      await act(async () => {
        trigger!.click();
        await vi.waitFor(() => {
          expect(warnSpy).toHaveBeenCalledWith(
            "[i18n] could not load CJK variable font",
            expect.any(Error),
          );
        });
      });

      // Allow a macrotask turn so any unhandled rejection would surface
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(cjkFontLoader).toHaveBeenCalledTimes(1);
      expect(unhandledRejections).toEqual([]);

      // Menu remains rendered and selecting a language still works
      const items = Array.from(container.querySelectorAll<HTMLElement>(".dropdown-item"));
      const frenchItem = items.find((el) => el.textContent?.includes("Français"));
      expect(frenchItem).toBeDefined();

      await act(async () => {
        frenchItem!.click();
        await vi.waitFor(() => {
          expect(i18nMod.default.language).toBe("fr-FR");
          expect(i18nMod.useLanguageStore.getState().preference).toBe("fr-FR");
        });
      });

      expect(container.querySelector(".dropdown-menu")).toBeNull();
      expect(container.querySelector(".dropdown-trigger")?.textContent).toContain("Français");
    } finally {
      nodeProcess?.off?.("unhandledRejection", onProcessRejection);
      window.removeEventListener("unhandledrejection", onWindowRejection);
      warnSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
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

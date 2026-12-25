import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { create } from "zustand";
import {
    readLanguagePreference,
    resolveLanguage,
    writeLanguagePreference,
    SUPPORTED_LANGUAGES,
    type LanguagePreference,
    type ResolvedLanguage,
} from "./language";

export * from "./language";

type LocaleModule = { default: Record<string, unknown> };
type LocaleLoader = () => Promise<LocaleModule>;
type Resources = Record<string, Record<string, Record<string, unknown>>>;

// English stays eagerly bundled as the instant fallback; non-English supported locales load on demand
const enModules = import.meta.glob<LocaleModule>("./locales/en/*.json", { eager: true });
const localeLoaderModules = import.meta.glob<LocaleModule>([
    "./locales/zh-CN/*.json",
    "./locales/fr-FR/*.json",
    "./locales/ro-RO/*.json",
]);

type NamespaceLoader = { ns: string; load: LocaleLoader };

function buildLocaleLoaders(): Map<string, NamespaceLoader[]> {
    const map = new Map<string, NamespaceLoader[]>();
    for (const [path, load] of Object.entries(localeLoaderModules)) {
        const match = path.match(/\.\/locales\/([^/]+)\/([^/]+)\.json$/);
        if (!match) continue;
        const [, lang, ns] = match;
        const list = map.get(lang) ?? [];
        list.push({ ns, load });
        map.set(lang, list);
    }
    return map;
}

const localeLoaders = buildLocaleLoaders();

export function collectResources(): Resources {
    const resources: Resources = {};
    for (const [path, mod] of Object.entries(enModules)) {
        const match = path.match(/\.\/locales\/([^/]+)\/([^/]+)\.json$/);
        if (!match) continue;
        const [, lang, ns] = match;
        (resources[lang] ??= {})[ns] = mod.default;
    }
    return resources;
}

const resources = collectResources();
export const NAMESPACES = Object.keys(resources.en ?? {});

const loadedLanguages = new Set<string>(["en"]);
const loadingLanguages = new Map<string, Promise<void>>();
let cjkFontPromise: Promise<void> | null = null;
let applySeq = 0;

export function hasLocaleLoader(language: ResolvedLanguage): boolean {
    if (language === "en") return NAMESPACES.length > 0;
    return (localeLoaders.get(language)?.length ?? 0) > 0;
}

export function needsCjkFont(language: string): boolean {
    return /^(zh|ja|ko)\b/i.test(language);
}

export function ensureLocaleFont(language: ResolvedLanguage): Promise<void> {
    if (!needsCjkFont(language)) return Promise.resolve();
    if (!cjkFontPromise) {
        cjkFontPromise = import("@fontsource-variable/noto-sans-sc")
            .then(() => undefined)
            .catch((err) => {
                cjkFontPromise = null;
                console.warn("[i18n] could not load CJK variable font", err);
            });
    }
    return cjkFontPromise;
}

export async function loadLocaleResources(language: ResolvedLanguage): Promise<void> {
    if (language === "en" || loadedLanguages.has(language)) return;
    const existing = loadingLanguages.get(language);
    if (existing) return existing;

    const entries = localeLoaders.get(language);
    if (!entries?.length) return;

    const pending = Promise.all(
        entries.map(async ({ ns, load }) => {
            const mod = await load();
            const data = mod.default;
            (resources[language] ??= {})[ns] = data;
            if (i18n.isInitialized) {
                i18n.addResourceBundle(language, ns, data, true, true);
            }
        }),
    )
        .then(() => {
            loadedLanguages.add(language);
        })
        .finally(() => {
            loadingLanguages.delete(language);
        });

    loadingLanguages.set(language, pending);
    return pending;
}

type LanguageState = {
    preference: LanguagePreference;
    language: ResolvedLanguage;
    setPreference: (preference: LanguagePreference) => void;
};

export const useLanguageStore = create<LanguageState>((set) => ({
    preference: "system",
    language: "en",
    setPreference: (preference) => {
        writeLanguagePreference(preference);
        const language = resolveLanguage(preference);
        set({ preference, language });
        void applyLanguage(language);
    },
}));

export async function applyLanguage(language: ResolvedLanguage): Promise<void> {
    const seq = ++applySeq;
    if (typeof document !== "undefined") document.documentElement.lang = language;
    try {
        await Promise.all([loadLocaleResources(language), ensureLocaleFont(language)]);
    } catch (err) {
        console.warn(`[i18n] failed to load locale "${language}", falling back to English`, err);
        return;
    }
    if (seq !== applySeq) return;
    if (i18n.language !== language) await i18n.changeLanguage(language);
}

let initialized = false;
let i18nReadyPromise: Promise<void> = Promise.resolve();

/** awaits initial non-English locale/font load so the first rendered frame never flashes English */
export function waitForI18n(): Promise<void> {
    return i18nReadyPromise;
}

/** runs before the first render so the first frame is already in the right language */
export function initI18n() {
    if (initialized) return i18n;
    initialized = true;

    const preference = readLanguagePreference();
    const language = resolveLanguage(preference);
    useLanguageStore.setState({ preference, language });
    if (typeof document !== "undefined") document.documentElement.lang = language;

    void i18n.use(initReactI18next).init({
        resources,
        lng: "en",
        fallbackLng: "en",
        supportedLngs: [...SUPPORTED_LANGUAGES],
        ns: NAMESPACES,
        defaultNS: "common",
        fallbackNS: "common",
        // react escapes on render; strings are never treated as html
        interpolation: { escapeValue: false },
        returnNull: false,
        initAsync: false,
        missingKeyHandler: import.meta.env.DEV
            ? (lngs, ns, key) => console.warn(`[i18n] missing key ${ns}:${key} (${lngs.join(",")})`)
            : undefined,
        saveMissing: import.meta.env.DEV,
        react: { useSuspense: false },
    });

    i18nReadyPromise = language === "en" ? Promise.resolve() : applyLanguage(language);

    // "follow system" re-resolves when the webview reports a new system language
    if (typeof window !== "undefined") {
        window.addEventListener("languagechange", () => {
            const { preference } = useLanguageStore.getState();
            if (preference !== "system") return;
            const next = resolveLanguage("system");
            useLanguageStore.setState({ language: next });
            void applyLanguage(next);
        });
    }

    return i18n;
}

/** translate outside react (notices, stores, module helpers); reads the current language at call time */
export function t(key: string, options?: Record<string, unknown>): string {
    return i18n.t(key, options as never) as unknown as string;
}

export function currentLanguage(): ResolvedLanguage {
    return useLanguageStore.getState().language;
}

export default i18n;

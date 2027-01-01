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

// only English is eagerly bundled; non-English locales are lazy-loaded on demand
const enModules = import.meta.glob<LocaleModule>("./locales/en/*.json", { eager: true });
const lazyModules = import.meta.glob<LocaleModule>([
    "./locales/*/*.json",
    "!./locales/en/*.json",
]);

type NamespaceLoader = { ns: string; load: LocaleLoader };

function buildLocaleLoaders(): Map<string, NamespaceLoader[]> {
    const map = new Map<string, NamespaceLoader[]>();
    for (const [path, load] of Object.entries(lazyModules)) {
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
            return { ns, data: mod.default };
        }),
    )
        .then((loaded) => {
            const langResources = (resources[language] ??= {});
            for (const { ns, data } of loaded) {
                langResources[ns] = data;
                if (i18n.isInitialized) {
                    i18n.addResourceBundle(language, ns, data, true, true);
                }
            }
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
    setPreference: (preference: LanguagePreference) => Promise<boolean>;
};

export const useLanguageStore = create<LanguageState>(() => ({
    preference: "en",
    language: "en",
    setPreference: (preference) => {
        const language = resolveLanguage(preference);
        return applyLanguage(language, { preference, persist: true });
    },
}));

function activeResolvedLanguage(): ResolvedLanguage {
    if (i18n.isInitialized && SUPPORTED_LANGUAGES.includes(i18n.language as ResolvedLanguage)) {
        return i18n.language as ResolvedLanguage;
    }
    return "en";
}

type ApplyLanguageOptions = {
    preference?: LanguagePreference;
    persist?: boolean;
};

export async function applyLanguage(
    language: ResolvedLanguage,
    options?: ApplyLanguageOptions,
): Promise<boolean> {
    const seq = ++applySeq;
    const prevLanguage = activeResolvedLanguage();

    try {
        await Promise.all([loadLocaleResources(language), ensureLocaleFont(language)]);
        if (seq !== applySeq) return false;

        if (i18n.language !== language) {
            await i18n.changeLanguage(language);
            if (seq !== applySeq) return false;
        }
    } catch (err) {
        // Guard rollback with seq so a late failure never overrides a newer selection
        if (seq !== applySeq) return false;

        const keptLanguage = activeResolvedLanguage() || prevLanguage;
        console.warn(`[i18n] failed to load locale "${language}", keeping "${keptLanguage}"`, err);
        if (typeof document !== "undefined") {
            document.documentElement.lang = keptLanguage;
        }
        const state = useLanguageStore.getState();
        if (state.language !== keptLanguage || state.preference !== keptLanguage) {
            useLanguageStore.setState({
                preference: keptLanguage,
                language: keptLanguage,
            });
        }
        return false;
    }

    if (typeof document !== "undefined") {
        document.documentElement.lang = language;
    }

    const nextPreference = options?.preference;
    if (nextPreference !== undefined) {
        useLanguageStore.setState({ preference: nextPreference, language });
        if (options?.persist) {
            writeLanguagePreference(nextPreference);
        }
    } else {
        useLanguageStore.setState({ language });
    }
    return true;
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
    useLanguageStore.setState({
        preference: "en",
        language: "en",
    });
    if (typeof document !== "undefined") document.documentElement.lang = "en";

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

    i18nReadyPromise =
        language === "en"
            ? Promise.resolve()
            : applyLanguage(language, { preference, persist: false }).then(() => undefined);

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

// language preference, kept apart from the theme so "reset appearance" never touches it

export type ResolvedLanguage = "en" | "zh-CN" | "fr-FR" | "ro-RO" | "ru-RU";
export type LanguagePreference = ResolvedLanguage;

export const SUPPORTED_LANGUAGES: readonly ResolvedLanguage[] = ["en", "zh-CN", "fr-FR", "ro-RO", "ru-RU"];
export const LANGUAGE_STORAGE_KEY = "amverge.language.v1";

export function isLanguagePreference(value: unknown): value is LanguagePreference {
    return SUPPORTED_LANGUAGES.includes(value as ResolvedLanguage);
}

export function resolveLanguage(preference: LanguagePreference): ResolvedLanguage {
    return SUPPORTED_LANGUAGES.includes(preference) ? preference : "en";
}

// held in memory too, so a session whose storage fails still keeps the choice
let sessionPreference: LanguagePreference | null = null;

export function readLanguagePreference(): LanguagePreference {
    if (sessionPreference) return sessionPreference;
    try {
        const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as unknown;
            const value = typeof parsed === "object" && parsed !== null
                ? (parsed as { preference?: unknown }).preference
                : parsed;
            if (isLanguagePreference(value)) return value;
        }
    } catch {
        // unreadable or invalid storage falls back to english
    }
    return "en";
}

export function writeLanguagePreference(preference: LanguagePreference) {
    sessionPreference = preference;
    try {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, JSON.stringify({ preference }));
    } catch (err) {
        console.warn("[i18n] could not save the language preference", err);
    }
}

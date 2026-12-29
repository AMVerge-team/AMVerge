/**
 * Maps Crowdin / BCP-47 locale codes to flag PNGs hosted on amverge.app.
 */
const FLAGS_BASE_URL = "https://www.amverge.app/flags";

export const LOCALE_FLAGS: Readonly<Record<string, string>> = {
  "af-ZA": "south-africa.png",
  "ar-SA": "saudi-arabia.png",
  "ca-ES": "spain.png",
  "cs-CZ": "czechia.png",
  "da-DK": "denmark.png",
  "de-DE": "germany.png",
  "el-GR": "greece.png",
  en: "uk.png",
  "en-US": "uk.png",
  "es-ES": "spain.png",
  "fi-FI": "finland.png",
  "fr-FR": "france.png",
  "he-IL": "israel.png",
  "hu-HU": "hungary.png",
  "it-IT": "italy.png",
  "ja-JP": "japan.png",
  "ko-KR": "south-korea.png",
  "nl-NL": "netherlands.png",
  "no-NO": "norway.png",
  "pl-PL": "poland.png",
  "pt-BR": "brazil.png",
  "pt-PT": "portugal.png",
  "ro-RO": "romania.png",
  "ru-RU": "russia.png",
  "sr-SP": "serbia.png",
  "sv-SE": "sweden.png",
  "tr-TR": "turkey.png",
  "uk-UA": "ukraine.png",
  "vi-VN": "vietnam.png",
  "zh-CN": "china.png",
  "zh-TW": "taiwan.png",
};

export function getLocaleFlag(locale: string): string | undefined {
  const file = LOCALE_FLAGS[locale];
  return file ? `${FLAGS_BASE_URL}/${file}` : undefined;
}

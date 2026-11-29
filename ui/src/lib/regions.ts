const unknownRegionCodes = new Set(["XX", "ZZ", "UN"]);

export function knownRegionCode(code?: string) {
  const normalized = code?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(normalized) && !unknownRegionCodes.has(normalized) ? normalized : "";
}

export function regionFlag(code?: string) {
  const normalized = code?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(normalized)) return "";
  return String.fromCodePoint(...Array.from(normalized, (character) => 0x1f1e6 + character.charCodeAt(0) - 65));
}

export function displayRegionFlag(code?: string) {
  const normalized = knownRegionCode(code);
  if (!normalized) return "";
  return normalized === "TW" ? "🇨🇳" : regionFlag(normalized);
}

export function regionName(code: string, locales: string[]) {
  if (!/^[A-Z]{2}$/.test(code)) return code;
  try {
    return new Intl.DisplayNames(locales, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const siteRegionCodes: Record<string, string> = {
  "中国": "CN", "china": "CN", "cn": "CN",
  "中国台湾": "TW", "台湾": "TW", "taiwan": "TW", "tw": "TW",
  "中国香港": "HK", "香港": "HK", "hong kong": "HK", "hk": "HK",
  "中国澳门": "MO", "澳门": "MO", "macau": "MO", "macao": "MO", "mo": "MO",
  "新加坡": "SG", "singapore": "SG", "sg": "SG",
  "美国": "US", "美西": "US", "美东": "US", "united states": "US", "usa": "US", "us": "US",
  "德国": "DE", "germany": "DE", "de": "DE",
  "日本": "JP", "japan": "JP", "jp": "JP",
  "韩国": "KR", "korea": "KR", "south korea": "KR", "kr": "KR",
  "英国": "GB", "uk": "GB", "united kingdom": "GB", "gb": "GB",
  "荷兰": "NL", "netherlands": "NL", "nl": "NL",
  "法国": "FR", "france": "FR", "fr": "FR",
  "加拿大": "CA", "canada": "CA", "ca": "CA",
  "澳大利亚": "AU", "australia": "AU", "au": "AU",
  "马来西亚": "MY", "malaysia": "MY", "my": "MY",
  "越南": "VN", "vietnam": "VN", "vn": "VN",
  "泰国": "TH", "thailand": "TH", "th": "TH",
  "印度": "IN", "india": "IN", "in": "IN",
  "印尼": "ID", "印度尼西亚": "ID", "indonesia": "ID", "id": "ID",
  "菲律宾": "PH", "philippines": "PH", "ph": "PH",
  "瑞士": "CH", "switzerland": "CH", "ch": "CH",
  "卢森堡": "LU", "luxembourg": "LU", "lu": "LU",
  "芬兰": "FI", "finland": "FI", "fi": "FI",
  "瑞典": "SE", "sweden": "SE", "se": "SE",
  "爱尔兰": "IE", "ireland": "IE", "ie": "IE",
  "意大利": "IT", "italy": "IT", "it": "IT",
  "西班牙": "ES", "spain": "ES", "es": "ES",
  "波兰": "PL", "poland": "PL", "pl": "PL",
  "俄罗斯": "RU", "russia": "RU", "ru": "RU",
  "土耳其": "TR", "turkey": "TR", "tr": "TR",
  "巴西": "BR", "brazil": "BR", "br": "BR",
  "阿根廷": "AR", "argentina": "AR", "ar": "AR",
  "阿联酋": "AE", "uae": "AE", "ae": "AE",
  "以色列": "IL", "israel": "IL", "il": "IL",
  "南非": "ZA", "south africa": "ZA", "za": "ZA",
  "新西兰": "NZ", "new zealand": "NZ", "nz": "NZ",
  "奥地利": "AT", "austria": "AT", "at": "AT",
  "比利时": "BE", "belgium": "BE", "be": "BE",
  "挪威": "NO", "norway": "NO", "no": "NO",
  "丹麦": "DK", "denmark": "DK", "dk": "DK",
  "捷克": "CZ", "czechia": "CZ", "cz": "CZ",
  "葡萄牙": "PT", "portugal": "PT", "pt": "PT",
  "希腊": "GR", "greece": "GR", "gr": "GR",
  "墨西哥": "MX", "mexico": "MX", "mx": "MX",
  "智利": "CL", "chile": "CL", "cl": "CL",
};

export function siteRegionCode(site: { name: string }) {
  const [first = "", second = ""] = site.name
    .trim()
    .split(/[-–—·｜|]/, 2)
    .map((part) => part.trim().toLowerCase());
  if (!first) return "";
  if (first === "中国" || first === "china") {
    const sub = second ? (siteRegionCodes[second] ?? siteRegionCodes[second.split(/\s+/, 1)[0] ?? ""]) : undefined;
    return sub ?? "CN";
  }
  const direct = siteRegionCodes[first];
  if (direct) return direct;
  const firstWord = first.split(/\s+/, 1)[0] ?? "";
  if (firstWord === "中国" || firstWord === "china") {
    const secondWord = first.slice(firstWord.length).trim().split(/\s+/, 1)[0] ?? "";
    return siteRegionCodes[secondWord] ?? "CN";
  }
  return siteRegionCodes[firstWord] ?? "";
}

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

const chinaSubRegionNames = new Map<string, string>([
  ["中国台湾", "TW"], ["台湾", "TW"], ["taiwan", "TW"], ["tw", "TW"],
  ["中国香港", "HK"], ["香港", "HK"], ["hong kong", "HK"], ["hk", "HK"],
  ["中国澳门", "MO"], ["澳门", "MO"], ["macau", "MO"], ["macao", "MO"], ["mo", "MO"],
]);

const siteRegionNames = new Map<string, string>([
  ["中国", "CN"], ["china", "CN"],
  ["中国台湾", "TW"], ["台湾", "TW"], ["taiwan", "TW"],
  ["中国香港", "HK"], ["香港", "HK"], ["hong kong", "HK"],
  ["中国澳门", "MO"], ["澳门", "MO"], ["macau", "MO"], ["macao", "MO"],
  ["新加坡", "SG"], ["singapore", "SG"],
  ["美国", "US"], ["美西", "US"], ["美东", "US"], ["united states", "US"], ["usa", "US"],
  ["德国", "DE"], ["germany", "DE"],
  ["日本", "JP"], ["japan", "JP"],
  ["韩国", "KR"], ["korea", "KR"], ["south korea", "KR"],
  ["英国", "GB"], ["united kingdom", "GB"], ["uk", "GB"],
  ["荷兰", "NL"], ["netherlands", "NL"],
  ["法国", "FR"], ["france", "FR"],
  ["加拿大", "CA"], ["canada", "CA"],
  ["澳大利亚", "AU"], ["australia", "AU"],
  ["马来西亚", "MY"], ["malaysia", "MY"],
  ["越南", "VN"], ["vietnam", "VN"],
  ["泰国", "TH"], ["thailand", "TH"],
  ["印度", "IN"], ["india", "IN"],
  ["印尼", "ID"], ["印度尼西亚", "ID"], ["indonesia", "ID"],
  ["菲律宾", "PH"], ["philippines", "PH"],
  ["瑞士", "CH"], ["switzerland", "CH"],
  ["卢森堡", "LU"], ["luxembourg", "LU"],
  ["芬兰", "FI"], ["finland", "FI"],
  ["瑞典", "SE"], ["sweden", "SE"],
  ["爱尔兰", "IE"], ["ireland", "IE"],
  ["意大利", "IT"], ["italy", "IT"],
  ["西班牙", "ES"], ["spain", "ES"],
  ["波兰", "PL"], ["poland", "PL"],
  ["俄罗斯", "RU"], ["russia", "RU"],
  ["土耳其", "TR"], ["turkey", "TR"],
  ["巴西", "BR"], ["brazil", "BR"],
  ["阿根廷", "AR"], ["argentina", "AR"],
  ["阿联酋", "AE"], ["uae", "AE"],
  ["以色列", "IL"], ["israel", "IL"],
  ["南非", "ZA"], ["south africa", "ZA"],
  ["新西兰", "NZ"], ["new zealand", "NZ"],
  ["奥地利", "AT"], ["austria", "AT"],
  ["比利时", "BE"], ["belgium", "BE"],
  ["挪威", "NO"], ["norway", "NO"],
  ["丹麦", "DK"], ["denmark", "DK"],
  ["捷克", "CZ"], ["czechia", "CZ"],
  ["葡萄牙", "PT"], ["portugal", "PT"],
  ["希腊", "GR"], ["greece", "GR"],
  ["墨西哥", "MX"], ["mexico", "MX"],
  ["智利", "CL"], ["chile", "CL"],
]);

// Ambiguous 2-letter ISO codes that collide with common English/IT labels
// (IN, NO, AT, IT, BE, ID, MY) are intentionally omitted; use full names for them.
const uppercaseSiteRegionCodes = new Set([
  "CN", "TW", "HK", "MO", "SG", "US", "DE", "JP", "KR", "GB",
  "NL", "FR", "CA", "AU", "VN", "TH", "PH", "CH", "LU", "FI",
  "SE", "IE", "ES", "PL", "RU", "TR", "BR", "AR", "AE", "IL",
  "ZA", "NZ", "DK", "CZ", "PT", "GR", "MX", "CL",
]);

function matchRegionPrefix(segment: string, table: Map<string, string>) {
  const direct = table.get(segment);
  if (direct) return direct;
  const words = segment.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const twoWords = table.get(`${words[0]} ${words[1]}`);
    if (twoWords) return twoWords;
  }
  return words.length >= 1 ? table.get(words[0]) ?? "" : "";
}

export function siteRegionCode(site: { name: string }) {
  const [rawFirst = "", rawSecond = ""] = site.name
    .trim()
    .split(/[-–—·｜|]/, 2)
    .map((part) => part.trim());
  if (!rawFirst) return "";
  const first = rawFirst.toLowerCase();
  const second = rawSecond.toLowerCase();
  if (first === "中国" || first === "china" || rawFirst === "CN") {
    return (second ? matchRegionPrefix(second, chinaSubRegionNames) : "") || "CN";
  }
  if (uppercaseSiteRegionCodes.has(rawFirst)) {
    return rawFirst;
  }
  const words = first.split(/\s+/).filter(Boolean);
  if (words[0] === "中国" || words[0] === "china") {
    const rest = words.slice(1).join(" ");
    return (rest ? matchRegionPrefix(rest, chinaSubRegionNames) : "") || "CN";
  }
  return matchRegionPrefix(first, siteRegionNames);
}

import * as fs from 'fs';

export type PropertyMap = Record<string, string>;

/** Parses a Java-style .properties file (key=value, # or ! comments). */
export function parseProperties(content: string): PropertyMap {
  const out: PropertyMap = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const idx = line.indexOf('=');
    if (idx < 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

export function loadPropertiesFile(file: string, required = true): PropertyMap {
  if (!fs.existsSync(file)) {
    if (required) throw new Error(`Properties file not found: ${file}`);
    return {};
  }
  return parseProperties(fs.readFileSync(file, 'utf8'));
}

/** sailpoint.url -> SAILPOINT_URL ; user.alice.mgr.password -> USER_ALICE_MGR_PASSWORD */
export function toEnvVarName(key: string): string {
  return key.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
}

/** Resolves ${NAME} placeholders from process.env, then from other properties. Unresolved -> ''. */
export function interpolate(props: PropertyMap): PropertyMap {
  const out: PropertyMap = {};
  for (const [key, value] of Object.entries(props)) {
    out[key] = value.replace(/\$\{([^}]+)\}/g, (_m, name: string) => process.env[name] ?? props[name] ?? '');
  }
  return out;
}

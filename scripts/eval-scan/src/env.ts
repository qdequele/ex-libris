import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Env = (name: string) => string | undefined;

const FUNCTIONS_ENV = fileURLToPath(new URL('../../../supabase/functions/.env', import.meta.url));
const ROOT_ENV_LOCAL = fileURLToPath(new URL('../../../.env.local', import.meta.url));

/**
 * Names taken from the root `.env.local`: the Gateway key and the evaluation catalogue. Nothing
 * else: that file also holds the ingestion's admin key, which the evaluation must not use.
 */
const ROOT_NAMES = new Set([
  'GATEWAY_API_KEY',
  'VISION_API_KEY',
  'VISION_BASE_URL',
  'EVAL_MEILI_URL',
  'EVAL_MEILI_KEY',
]);

/** `NAME=value` lines of an env file (quotes stripped); empty when the file is missing. */
export function parseEnvFile(text: string, only?: ReadonlySet<string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!match?.[1] || (only && !only.has(match[1]))) continue;
    const value = (match[2] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value !== '') values[match[1]] = value;
  }
  return values;
}

function readEnvFile(path: string, only?: ReadonlySet<string>): Record<string, string> {
  try {
    return parseEnvFile(readFileSync(path, 'utf8'), only);
  } catch {
    return {};
  }
}

/**
 * Environment of the run, first value found: the process environment, the root `.env.local`
 * (only `ROOT_NAMES`), then `supabase/functions/.env` (local Meilisearch keys).
 */
export function loadEnv(
  paths: { rootEnvLocal: string; functionsEnv: string } = {
    rootEnvLocal: ROOT_ENV_LOCAL,
    functionsEnv: FUNCTIONS_ENV,
  },
): Env {
  const root = readEnvFile(paths.rootEnvLocal, ROOT_NAMES);
  const functions = readEnvFile(paths.functionsEnv);
  return (name) => {
    const fromProcess = process.env[name]?.trim();
    return fromProcess ? fromProcess : (root[name] ?? functions[name]);
  };
}

/** The AI Gateway key: `VISION_API_KEY` (as the functions name it), else `GATEWAY_API_KEY`. */
export function visionApiKey(env: Env): string | undefined {
  return env('VISION_API_KEY') ?? env('GATEWAY_API_KEY');
}

export interface CatalogueConfig {
  url: string;
  apiKey: string;
  /** Which variables were used, for the report (never the URL or the key themselves). */
  label: string;
}

/**
 * The catalogue the matching searches: `EVAL_MEILI_URL` / `EVAL_MEILI_KEY` (the production
 * catalogue, a search key), else the local Meilisearch of `supabase/functions/.env`.
 */
export function catalogueConfig(env: Env): CatalogueConfig {
  const evalUrl = env('EVAL_MEILI_URL');
  const evalKey = env('EVAL_MEILI_KEY');
  if (evalUrl && evalKey) return { url: evalUrl, apiKey: evalKey, label: 'EVAL_MEILI_URL' };
  if (evalUrl || evalKey) {
    throw new Error('Set both EVAL_MEILI_URL and EVAL_MEILI_KEY, or neither (local catalogue)');
  }
  const apiKey = env('MEILI_TENANT_PARENT_KEY');
  if (!apiKey) {
    throw new Error(
      'No catalogue: set EVAL_MEILI_URL and EVAL_MEILI_KEY, or MEILI_TENANT_PARENT_KEY in supabase/functions/.env',
    );
  }
  // Meilisearch as seen from this machine, not from the edge runtime.
  return {
    url: env('MEILI_PUBLIC_URL') ?? 'http://localhost:7711',
    apiKey,
    label: 'local (MEILI_PUBLIC_URL)',
  };
}

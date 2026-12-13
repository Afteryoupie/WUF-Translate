import type { SettingsSnapshotPayload, WufLocalSecrets, WufSettings } from '../types.ts';
import {
  applyRuntimePlatformAdaptations,
  DEFAULT_LOCAL_SECRETS,
  DEFAULT_SETTINGS,
  detectRuntimePlatform,
  resolvePresetProvider,
  resolveProviderConfig,
  sanitizeLocalSecrets,
  sanitizeWufSettings,
} from './provider-profiles.ts';

export const SYNC_STORAGE_KEY = 'wufSettings';
export const LOCAL_SECRETS_KEY = 'wufSecrets';

function getChromeStorage(): typeof chrome.storage | null {
  return globalThis.chrome?.storage ?? null;
}

export async function loadSavedSettings(): Promise<WufSettings> {
  const storage = getChromeStorage();
  if (!storage?.sync) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const raw = await storage.sync.get(SYNC_STORAGE_KEY);
  const stored = raw?.[SYNC_STORAGE_KEY];
  if (!stored || typeof stored !== 'object') {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return sanitizeWufSettings(stored, DEFAULT_SETTINGS).settings;
}

export async function loadLocalSecrets(): Promise<WufLocalSecrets> {
  const storage = getChromeStorage();
  if (!storage?.local) {
    return structuredClone(DEFAULT_LOCAL_SECRETS);
  }
  const raw = await storage.local.get(LOCAL_SECRETS_KEY);
  const stored = raw?.[LOCAL_SECRETS_KEY];
  if (!stored || typeof stored !== 'object') {
    return structuredClone(DEFAULT_LOCAL_SECRETS);
  }
  return sanitizeLocalSecrets(stored, DEFAULT_LOCAL_SECRETS);
}

export async function loadSettingsSnapshot(
  platform: string = detectRuntimePlatform(),
): Promise<SettingsSnapshotPayload> {
  const [savedSettings, secrets] = await Promise.all([
    loadSavedSettings(),
    loadLocalSecrets(),
  ]);
  const runtimeSettings = applyRuntimePlatformAdaptations(savedSettings, platform);

  return {
    savedSettings,
    runtimeSettings,
    apiKeys: structuredClone(secrets.providerApiKeys),
    activeProvider: resolveProviderConfig(
      savedSettings,
      secrets,
      savedSettings.activeProviderType,
      undefined,
      platform,
    ),
    webpageProvider: resolvePresetProvider(
      savedSettings,
      secrets,
      'webpage',
      undefined,
      undefined,
      platform,
    ),
    subtitleProvider: resolvePresetProvider(
      savedSettings,
      secrets,
      'subtitle',
      undefined,
      undefined,
      platform,
    ),
  };
}

/**
 * Persists user settings to chrome.storage.sync (strictly free of API keys)
 * and persists API keys exclusively to chrome.storage.local.
 */
// All mutation messages pass through the background worker. Read the base
// inside the queue so each patch sees the preceding successful write.
let mutationTail = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(operation);
  mutationTail = result.then(() => undefined, () => undefined);
  return result;
}

async function writeSettings(raw: unknown) {
  const { settings, warnings } = sanitizeWufSettings(raw, await loadSavedSettings());
  await getChromeStorage()?.sync?.set({ [SYNC_STORAGE_KEY]: settings, theme: settings.theme });
  return warnings;
}

export function saveSettingsAndSecrets(
  settingsPatch?: Partial<WufSettings>,
  apiKeysPatch?: Partial<WufLocalSecrets['providerApiKeys']>,
): Promise<SettingsSnapshotPayload> {
  return enqueue(async () => {
    if (settingsPatch && typeof settingsPatch === 'object') await writeSettings(settingsPatch);
    if (apiKeysPatch && typeof apiKeysPatch === 'object') {
      const secrets = sanitizeLocalSecrets({ providerApiKeys: apiKeysPatch }, await loadLocalSecrets());
      await getChromeStorage()?.local?.set({ [LOCAL_SECRETS_KEY]: secrets });
    }
    return loadSettingsSnapshot();
  });
}

export function clearAllSettings(): Promise<SettingsSnapshotPayload> {
  return enqueue(async () => {
    const storage = getChromeStorage();
    if (storage?.sync) {
      if (storage.sync.clear) await storage.sync.clear();
      else await storage.sync.remove?.([SYNC_STORAGE_KEY, 'theme']);
      await storage.sync.set({ [SYNC_STORAGE_KEY]: structuredClone(DEFAULT_SETTINGS), theme: DEFAULT_SETTINGS.theme });
    }
    if (storage?.local) {
      if (storage.local.clear) await storage.local.clear();
      else await storage.local.remove?.([LOCAL_SECRETS_KEY]);
      await storage.local.set({ [LOCAL_SECRETS_KEY]: structuredClone(DEFAULT_LOCAL_SECRETS) });
    }
    return loadSettingsSnapshot();
  });
}

export const exportSanitizedSettings = () => enqueue(loadSavedSettings);

export function importSanitizedSettings(raw: unknown) {
  return enqueue(async () => {
    const warnings = await writeSettings(raw);
    return { snapshot: await loadSettingsSnapshot(), warnings };
  });
}

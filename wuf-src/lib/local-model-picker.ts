import type { ProviderProfileType } from '../types.ts';
import { inferProviderType } from './provider-performance.ts';
import {
  fetchLocalModelEntries,
  resolveSavedModelId,
  type LocalModelEntry,
} from './watchdog-client.ts';

export interface PickerControlLike {
  value: string;
  hidden: boolean;
  disabled: boolean;
  textContent?: string | null;
  options?: Array<{ text: string; value: string }>;
  replaceChildren?: (...nodes: unknown[]) => void;
  add?: (option: { text: string; value: string }) => void;
  addEventListener: (type: string, listener: () => void) => void;
  dispatchEvent: (event: Event) => boolean;
}

type PickerField = Pick<PickerControlLike, 'value' | 'hidden' | 'addEventListener' | 'dispatchEvent'>;

export interface LocalModelPickerBindings {
  baseUrl: PickerField;
  input: PickerField;
  select: PickerControlLike;
  refresh?: Pick<PickerControlLike, 'disabled' | 'addEventListener'>;
  clear?: Pick<PickerControlLike, 'addEventListener'>;
  status?: Pick<PickerControlLike, 'textContent'>;
  hint?: PickerControlLike;
  apiKey?: PickerField;
  t: (key: string) => string;
  getProviderType?: () => ProviderProfileType;
  onModelChange?: (model: string) => void;
}

function createOption(text: string, value: string): { text: string; value: string } {
  if (typeof globalThis.Option === 'function') {
    return new globalThis.Option(text, value);
  }
  return { text, value };
}

function populateSelectOptions(
  select: PickerControlLike,
  models: LocalModelEntry[],
  savedModel: string,
  defaultLabel: string,
): { resolved: string; normalizedFromAlias: boolean } {
  const items: Array<{ text: string; value: string }> = [
    createOption(defaultLabel, ''),
  ];
  const seen = new Set<string>(['']);
  for (const model of models) {
    if (!seen.has(model.id)) {
      seen.add(model.id);
      items.push(createOption(model.name || model.id, model.id));
    }
  }
  const { resolved, normalizedFromAlias } = resolveSavedModelId(savedModel, models);
  if (resolved && !seen.has(resolved)) {
    items.push(createOption(resolved, resolved));
  }
  if (typeof select.replaceChildren === 'function') {
    select.replaceChildren(...items);
  } else {
    select.options = items;
  }
  select.value = resolved;
  return { resolved, normalizedFromAlias };
}

// Only controls on the same settings form share an in-flight catalog.
const catalogs = new WeakMap<PickerField, {
  endpoint: string; key: string; request: Promise<LocalModelEntry[]>;
}>();

function loadCatalog(base: PickerField, endpoint: string, key: string) {
  const active = catalogs.get(base);
  if (active?.endpoint === endpoint && active.key === key) return active.request;
  const request = fetchLocalModelEntries(endpoint, key).finally(() => {
    if (catalogs.get(base)?.request === request) catalogs.delete(base);
  });
  catalogs.set(base, { endpoint, key, request });
  return request;
}

export function bindLocalModelPicker(bindings: LocalModelPickerBindings): () => Promise<void> {
  const { baseUrl, input, select, refresh, clear, status, apiKey, t, getProviderType, onModelChange } = bindings;
  let refreshToken = 0;
  let selectionToken = 0;
  const local = () => (getProviderType?.() ?? inferProviderType(baseUrl.value)) === 'local';
  const setStatus = (message: string) => {
    if (status) status.textContent = message;
  };
  const notify = (value: string) => {
    input.value = select.value = value;
    input.dispatchEvent(new Event('input', { bubbles: !refresh }));
    onModelChange?.(value);
  };
  input.addEventListener('input', () => { selectionToken++; });
  select.addEventListener('change', () => notify(select.value));
  clear?.addEventListener('click', () => notify(''));

  const update = async () => {
    const token = ++refreshToken;
    const selection = selectionToken;
    const endpoint = baseUrl.value.trim();
    const key = apiKey?.value.trim() ?? '';
    const active = local();
    if (refresh) refresh.disabled = active;
    setStatus(active ? t('options.localModel.loading') : '');
    if (!active) {
      input.hidden = false;
      select.hidden = true;
      return;
    }

    const models = await loadCatalog(baseUrl, endpoint, key).catch(() => null);
    if (token !== refreshToken) return;
    if (refresh) refresh.disabled = false;
    if (!local() || baseUrl.value.trim() !== endpoint || (apiKey?.value.trim() ?? '') !== key) {
      input.hidden = false;
      select.hidden = true;
      setStatus('');
      return;
    }
    setStatus(t(models ? 'options.localModel.ready' : 'options.localModel.offlineError'));
    if (selection !== selectionToken) return;
    const saved = input.value.trim();
    const { resolved, normalizedFromAlias } = populateSelectOptions(
      select, models ?? [], saved, t('options.localModel.serverDefault'),
    );
    input.hidden = models !== null || !refresh;
    select.hidden = false;
    if (normalizedFromAlias && resolved !== saved) notify(resolved);
  };

  refresh?.addEventListener('click', () => void update());
  baseUrl.addEventListener('change', () => void update());
  apiKey?.addEventListener('change', () => void update());
  return update;
}

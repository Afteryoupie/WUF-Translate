import { WufProviderError } from './errors.ts';

function language(code: string): string {
  if (/^zh-(TW|HK|Hant)$/i.test(code)) return 'zh-Hant';
  if (/^zh(-CN|-Hans)?$/i.test(code)) return 'zh-Hans';
  return code;
}

export async function translateMicrosoft(
  texts: string[], target: string, source?: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<string[]> {
  if (!texts.length) return [];
  const timeout = AbortSignal.timeout(options?.timeoutMs || 30000);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const check = (res: Response) => {
    if (!res.ok) throw new WufProviderError('Microsoft Translator HTTP ' + res.status, {
      code: 'HTTP_ERROR', provider: 'microsoft-translate',
    });
    return res;
  };
  const token = await check(await fetch('https://edge.microsoft.com/translate/auth', { signal })).text();
  const params = new URLSearchParams({ 'api-version': '3.0', to: language(target) });
  if (source && source !== 'auto') params.set('from', language(source));
  const result = check(await fetch('https://api-edge.cognitive.microsofttranslator.com/translate?' + params, {
    method: 'POST', signal,
    headers: { Authorization: 'Bearer ' + token.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify(texts.map(Text => ({ Text }))),
  }));
  const rows = await result.json();
  if (!Array.isArray(rows) || rows.length !== texts.length ||
      rows.some(row => typeof row?.translations?.[0]?.text !== 'string')) {
    throw new WufProviderError('Invalid Microsoft Translator response', {
      code: 'INVALID_RESPONSE', provider: 'microsoft-translate',
    });
  }
  return rows.map(row => row.translations[0].text);
}

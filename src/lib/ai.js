// Minimal client for servers compatible with OpenAI's Chat Completions API.

export class AiError extends Error {}

/** Accepts a bare host, a base address or the full address of the endpoint. */
export function endpoint(address) {
  let s = address.trim() || 'https://api.openai.com/v1';
  if (!/^https?:\/\//i.test(s)) s = `${/^(localhost|127\.|\[::1\])/i.test(s) ? 'http' : 'https'}://${s}`;
  let url;
  try { url = new URL(s); } catch { throw new AiError('The address of the AI server is not valid.'); }
  let path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!path) path = '/v1';
  return `${url.origin}${path}/chat/completions${url.search}`;
}

export async function getAiSettings() {
  const { aiUrl = '', aiKey = '', aiModel = '' } = await chrome.storage.local.get(['aiUrl', 'aiKey', 'aiModel']);
  return aiModel && (aiUrl || aiKey) ? { aiUrl, aiKey, aiModel } : null;
}

export async function chat({ aiUrl, aiKey, aiModel }, messages, signal) {
  const url = endpoint(aiUrl);
  const { host } = new URL(url);
  let response;
  let body;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(aiKey && { Authorization: `Bearer ${aiKey}` }) },
      body: JSON.stringify({ model: aiModel, messages, stream: false }),
      credentials: 'omit',
      signal,
    });
    body = await response.text();
  } catch (e) {
    if (e.name === 'TimeoutError') throw new AiError(`The AI server ${host} took too long to answer.`);
    if (e.name === 'AbortError') throw e;
    throw new AiError(`The AI server ${host} cannot be reached.`);
  }
  let data;
  try { data = JSON.parse(body); } catch { /* reported below */ }
  if (!response.ok) {
    const detail = data?.error?.message ?? data?.error ?? data?.message;
    const reason = typeof detail === 'string' && detail ? detail.slice(0, 200) : `error ${response.status}`;
    throw new AiError(`The AI server ${host} refused the request: ${reason}`);
  }
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new AiError(`The AI server ${host} gave no usable answer. Check its address.`);
  return text;
}

/** First JSON object in an answer, whatever surrounds it; null if there is none. */
export function firstJson(answer) {
  const s = answer.replace(/<think>[\s\S]*?<\/think>/g, '');
  for (let start = s.indexOf('{'); start >= 0; start = s.indexOf('{', start + 1)) {
    let depth = 0;
    let quoted = false;
    for (let i = start; i < s.length; i++) {
      const c = s[i];
      if (quoted) {
        if (c === '\\') i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try { return JSON.parse(s.slice(start, i + 1)); } catch { break; }
      }
    }
  }
  return null;
}

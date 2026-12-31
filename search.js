// Searches the web using Perplexity's Search API, or anything that speaks the same
// format, such as LiteLLM. It returns text from pages the service has already read:
// this server never opens an address the model or a page gives it.
const MAX_RESULTS = 5;
const TOKENS_PER_PAGE = 1000;
const MAX_SNIPPET = 5000; // characters

export function createSearch({ apiKey, dailySearches = 200, url = 'https://api.perplexity.ai/search' }) {
  let today;
  let used = 0;

  function spend() {
    const date = new Date().toISOString().slice(0, 10);
    if (date !== today) { today = date; used = 0; }
    if (used >= dailySearches) throw new Error('Today’s limit for web searches has been reached. Carry on without searching, and say so.');
    used += 1;
  }

  return async function search(query, { signal } = {}) {
    spend();
    let res;
    let text;
    try {
      const timeout = AbortSignal.timeout(20_000);
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
        body: JSON.stringify({ query, max_results: MAX_RESULTS, max_tokens_per_page: TOKENS_PER_PAGE }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      text = await res.text();
    } catch (error) {
      signal?.throwIfAborted();
      console.error('Web search:', error.cause?.code ?? error.name);
      throw new Error('The web search did not work.');
    }
    if (!res.ok) {
      // Only the log gets the reason, which can name internal hosts or part of the key.
      const reason = text.slice(0, 500);
      console.error('Web search:', res.status, apiKey ? reason.replaceAll(apiKey, '[key]') : reason);
      throw new Error(res.status === 429 ? 'Web search is busy. Try again later.' : 'The web search did not work.');
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('The web search did not work.');
    }
    return (Array.isArray(data?.results) ? data.results : []).slice(0, MAX_RESULTS).map((r) => ({
      title: String(r.title ?? '').slice(0, 200),
      url: String(r.url ?? '').slice(0, 500),
      date: r.date ?? r.last_updated ?? undefined,
      text: String(r.snippet ?? '').slice(0, MAX_SNIPPET),
    }));
  };
}

import { gpApiAuthHeaders } from '~/lib/electionApiAuth';

const ELECTION_API_CACHE_SECONDS = 3600;

/**
 * On every election-data read, so one revalidateTag refreshes every page built
 * from them once the nightly load has swapped in new data (see
 * /api/revalidate-person, `scope: 'election-data'`).
 */
export const ELECTION_DATA_CACHE_TAG = 'election-data';

export type ElectionApiJsonResult = {
	status: number;
	ok: boolean;
	json: unknown;
};

/**
 * A non-ok response that must not be cached. Carries the status so the caller can
 * tell a retryable 5xx from a deterministic 4xx without re-parsing a message.
 */
export class ElectionApiError extends Error {
	public readonly status: number;

	/** True when gp-api refused the read on purpose (429, or 503 with Retry-After). */
	public readonly shed: boolean;

	public constructor(status: number, url: string, retryAfter?: string | null) {
		super(`election-api ${status} ${url}`);
		this.name = 'ElectionApiError';
		this.status = status;
		this.shed = status === 429 || (status === 503 && Boolean(retryAfter));
	}
}

/**
 * Authenticated election-api GET, keyed only on the URL so the shared 1h Data
 * Cache hits across isolates.
 *
 * The Authorization header is acquired OUTSIDE this URL cache (see
 * electionApiAuth): GP_API_SERVICE_TOKEN or the per-request Vercel OIDC token.
 * Keeping it out of the wrapped function means the bearer never enters the
 * URL cache key (fetch also uses cache:'no-store'), so a token that changes on
 * every request still shares one cache entry per URL.
 *
 * unstable_cache only works inside the Next server runtime. In CLI scripts (bun/tsx)
 * and unit tests the module still imports, but invoking unstable_cache outside the
 * runtime hangs/misbehaves — so we gate on NEXT_RUNTIME and fall back to an uncached
 * fetch there. Inside the Next runtime we do NOT swallow errors: a genuine cache-layer
 * or run() failure propagates to the caller instead of silently degrading.
 */
export async function fetchElectionApiJsonCached(
	url: string,
	tags?: readonly string[],
): Promise<ElectionApiJsonResult> {
	const authHeaders = await gpApiAuthHeaders();
	const run = async (): Promise<ElectionApiJsonResult> => {
		const res = await fetch(url, { headers: authHeaders, cache: 'no-store' });
		if (res.status === 404) return { status: 404, ok: false, json: null };
		// Anything else non-ok throws rather than returning: unstable_cache stores
		// whatever the wrapped function *returns*, so a returned failure would be
		// memoized under this URL for the full hour — and because the caller retries
		// through this same cached entry, run() would never re-execute. One transient
		// 5xx would blank the field site-wide until the window elapsed. 404 is the
		// exception: it is a real, stable answer worth caching.
		if (!res.ok) throw new ElectionApiError(res.status, url, res.headers.get('retry-after'));
		return { status: res.status, ok: true, json: await res.json() };
	};

	if (!process.env['NEXT_RUNTIME']) return run();

	const { unstable_cache } = await import('next/cache');
	return await unstable_cache(run, ['election-api-json', url], {
		revalidate: ELECTION_API_CACHE_SECONDS,
		tags: [ELECTION_DATA_CACHE_TAG, ...(tags ?? [])],
	})();
}

/**
 * Authenticated gp-api GET for the reads outside `/v1/elections` (the
 * person-profile reads and voter-density), keyed only on the URL and tags for
 * the same reason as fetchElectionApiJsonCached: the Vercel OIDC token changes
 * on every request, so a fetch carrying it in the Next fetch cache key would
 * never hit.
 *
 * Only a 200 is cached, as the Next fetch cache did for these reads before.
 * Every other status throws ElectionApiError, so the caller maps it and the
 * next read asks gp-api again.
 *
 * The revalidate window and tags are part of the key because one URL has
 * several readers: the removals feed is read by the profile pages (1 hour,
 * `people-removals`) and by the sitemap (1 hour, `people-sitemap`). With a
 * shared entry, whichever wrote first would set the tags it is stored under.
 */
export const fetchGpApiJsonCached = async (url: string, cache: { revalidate: number; tags?: readonly string[] }): Promise<unknown> => {
	const authHeaders = await gpApiAuthHeaders();
	const run = async (): Promise<unknown> => {
		const res = await fetch(url, { headers: authHeaders, cache: 'no-store' });
		if (res.status !== 200) throw new ElectionApiError(res.status, url, res.headers.get('retry-after'));
		return res.json();
	};

	if (!process.env['NEXT_RUNTIME']) return run();

	const { unstable_cache } = await import('next/cache');
	return await unstable_cache(run, ['gp-api-json', url, String(cache.revalidate), ...(cache.tags ?? [])], {
		revalidate: cache.revalidate,
		...(cache.tags && cache.tags.length > 0 ? { tags: [...cache.tags] } : {}),
	})();
};

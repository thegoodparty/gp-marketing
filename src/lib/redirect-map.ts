import { dataset, projectId } from '~/lib/env';

export type RedirectRule = { to: string; permanent: boolean } | { gone: true };

export type RedirectMap = Record<string, RedirectRule>;

export interface RedirectEntry {
	field_fromUrl?: string;
	field_toUrl?: string;
	field_permanentRedirect?: boolean;
	field_redirectGone?: boolean;
}

/** GROQ for CMS-driven paths; keep in sync with `src/app/api/redirects/route.ts`. */
export const REDIRECTS_GROQ =
	'*[_type=="goodpartyOrg_redirects"][0].list_redirects[]{field_fromUrl,field_toUrl,field_permanentRedirect,field_redirectGone}';

const SANITY_QUERY_API_VERSION = '2025-10-08';

export function normalizePath(path: string): string {
	return path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path;
}

export function entriesToRedirectMap(entries: RedirectEntry[] | null | undefined): RedirectMap {
	const map: RedirectMap = {};
	if (!entries) return map;
	for (const entry of entries) {
		if (!entry.field_fromUrl) continue;
		if (entry.field_redirectGone) {
			map[normalizePath(entry.field_fromUrl)] = { gone: true };
		} else if (entry.field_toUrl) {
			map[normalizePath(entry.field_fromUrl)] = {
				to: entry.field_toUrl,
				permanent: entry.field_permanentRedirect ?? false,
			};
		}
	}
	return map;
}

const PEOPLE_ID8_RE = /^\/people\/(?:[^/]+-)?([0-9a-f]{8})(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

const peopleId8 = (path: string): string | undefined => PEOPLE_ID8_RE.exec(path)?.[1]?.toLowerCase();

const decodePath = (path: string): string => {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
};

/**
 * The /people route resolves a profile by the 8-hex id at the end of the slug
 * and ignores the name in front of it (a person with no name gets the bare id
 * as the whole slug), so a takedown entered for one spelling would leave every
 * other spelling (an old name, a typo Google kept) resolving and 308-ing to the
 * canonical URL. A gone entry on a /people URL therefore covers every slug with
 * the same id, answering each one with a 410 directly. That includes the legacy
 * `<name>-<full uuid>` form, whose first 8 hex are the id, and percent-encoded
 * paths, which the route decodes before resolving.
 */
export function findRedirectRule(map: RedirectMap, pathname: string): RedirectRule | undefined {
	const decoded = decodePath(pathname);
	const exact = map[pathname] ?? map[decoded];
	if (exact) return exact;

	const id8 = peopleId8(decoded);
	if (!id8) return undefined;
	for (const [from, rule] of Object.entries(map)) {
		if ('gone' in rule && peopleId8(decodePath(from)) === id8) return rule;
	}
	return undefined;
}

const REDIRECT_MAP_TTL_MS = 60_000;
const RETRY_AFTER_FAILURE_MS = 10_000;

let cachedMap: RedirectMap | null = null;
let cachedAt = 0;
let inflightPromise: Promise<RedirectMap> | null = null;

/**
 * Load redirect rules from Sanity without calling this app's `/api/redirects`.
 * Same-origin fetches from middleware deadlock Next.js dev (e.g. Bun + Turbopack).
 *
 * Results are cached in-memory for {@link REDIRECT_MAP_TTL_MS} to avoid an
 * uncached cross-network round-trip on every request. A failed refresh keeps
 * the last good map rather than throwing. The `next.revalidate`
 * hint is also passed so Vercel's Edge Data Cache can layer additional caching.
 */
export async function fetchRedirectMapFromSanityCdn(): Promise<RedirectMap> {
	const now = Date.now();
	if (cachedMap && now - cachedAt < REDIRECT_MAP_TTL_MS) {
		return cachedMap;
	}

	if (inflightPromise) return inflightPromise;

	inflightPromise = (async () => {
		try {
			const query = encodeURIComponent(REDIRECTS_GROQ);
			const url = `https://${projectId}.apicdn.sanity.io/v${SANITY_QUERY_API_VERSION}/data/query/${dataset}?query=${query}`;
			const res = await fetch(url, {
				headers: { Accept: 'application/json' },
				next: { revalidate: 60, tags: ['goodpartyOrg_redirects'] },
			});
			if (!res.ok) throw new Error(`Sanity CDN responded ${res.status}`);
			const data = (await res.json()) as { result: RedirectEntry[] | null };
			cachedMap = entriesToRedirectMap(data.result);
			cachedAt = Date.now();
			return cachedMap;
		} catch (error) {
			// Gone entries carry privacy takedowns, so a failed refresh keeps serving
			// the last good rules instead of letting removed pages load again. Only a
			// cold start with nothing cached throws. Retry in a few seconds, not on
			// every request.
			if (!cachedMap) throw error;
			cachedAt = Date.now() - REDIRECT_MAP_TTL_MS + RETRY_AFTER_FAILURE_MS;
			return cachedMap;
		} finally {
			inflightPromise = null;
		}
	})();

	return inflightPromise;
}

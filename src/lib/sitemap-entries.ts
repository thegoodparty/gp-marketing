/**
 * Shared sitemap fetchers for dynamic route and CLI scripts.
 * Uses sanityClient directly (not sanityFetch) to avoid draftMode() in metadata context.
 */

import type { MetadataRoute } from 'next';
import { sanityClient } from '~/sanity/sanityClient';
import {
	CITY_MTFCC,
	hasTownshipRace,
	holdsOnlyTownClerk,
	isCityOrTownMtfcc,
	knownCountySlugForCity,
	looksLikeDistrictSlug,
	pairCensusCityTwins,
	pairCensusTownTwins,
	TOWN_MTFCC,
} from '~/lib/electionsApi';
import {
	buildElectionPositionHrefFromRaceSlug,
	resolveElectionPositionFromRaceSlug,
	stripCountySuffix as stripCountySuffixFromHelpers,
} from '~/lib/electionsHelpers';
import { hasText } from '~/lib/peopleProfile';
import { buildPersonSlugFromBase, personIdSuffix } from '~/lib/personSlug';
import { FAQ_BASE_PATH, getFaqSitemapEntries } from '~/lib/faqSlugs';
import { ElectionApiError, fetchElectionApiJsonCached, fetchGpApiJsonCached } from '~/lib/electionApiFetch';
import { allFaqsQuery } from '~/sanity/groq';

/** 51 US state/DC codes (50 states + DC) */
export const US_STATE_CODES = [
	'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
] as const;

/** Single source of truth for sitemap IDs. Used by generateSitemaps() and sitemap-index route. */
/** The sitemap protocol's hard ceiling on URLs in a single sitemap file. */
export const MAX_URLS_PER_SITEMAP = 50_000;

/**
 * How many files the /people band is split across.
 *
 * People used to be sharded by the first letter of their slug, which is the
 * obvious scheme and the wrong one: American first names are not evenly spread
 * over the alphabet. That band put 71,025 URLs in the `j` shard — 42% over the
 * 50,000-URL ceiling above, which is a protocol violation, not a soft limit, so
 * a crawler is entitled to reject the whole file. `m` (44,915) and `d` (41,357)
 * were next in line, and the cure for each would have been another one-off
 * split.
 *
 * Sharding on the person id instead makes the split independent of names. The
 * id is a random uuid, so the shards are uniform by construction: against the
 * 71,025 live `j` URLs, 64 buckets ranged 1,037–1,176 around a mean of 1,110.
 * Against the whole 478k-URL corpus that is roughly 7.5k URLs per file, and the
 * ceiling is not reachable until the corpus is about six times larger.
 */
export const PEOPLE_SITEMAP_SHARD_COUNT = 64;

/** The people band's shard keys, in the order their sitemap ids run. */
export const PEOPLE_SITEMAP_SHARDS: readonly number[] = Array.from(
	{ length: PEOPLE_SITEMAP_SHARD_COUNT },
	(_, i) => i,
);

/**
 * Maps a person to their sitemap shard.
 *
 * Keyed on the same 8 hex chars the canonical URL ends in, so the shard holding
 * any /people/<name>-<id8> URL is `parseInt(id8, 16) % PEOPLE_SITEMAP_SHARD_COUNT`
 * — readable straight off the URL, which is what makes a bad shard debuggable.
 *
 * An id that yields no hex at all falls in shard 0 rather than being dropped: a
 * person with no shard is a person with no sitemap entry, and silently losing a
 * page is the one failure this band is built to avoid.
 */
export function peopleShardForPersonId(personId: string): number {
	const parsed = parseInt(personIdSuffix(personId), 16);
	return Number.isNaN(parsed) ? 0 : parsed % PEOPLE_SITEMAP_SHARD_COUNT;
}

/**
 * The first people shard id sits immediately after the state-election band
 * (id 0 = main, 1..N = state elections).
 *
 * There used to be a second per-state band listing every /candidate/<slug>.
 * It was retired when /candidate started permanently redirecting to /people:
 * a sitemap should advertise destinations, not redirects, and leaving ~248k
 * 308s in it spent crawl budget re-walking the migration on every pass.
 */
/**
 * The warning a shard should emit for holding `count` URLs, or null if it is
 * comfortably inside the ceiling.
 *
 * Split out as a pure function because the interesting case — a shard actually
 * over the threshold — costs 40,001 fixture people to reach through the fetch
 * path, and a test that can only afford the quiet side proves nothing about
 * where the line is.
 */
export const PEOPLE_SHARD_WARN_AT = MAX_URLS_PER_SITEMAP * 0.8;

export function peopleShardSizeWarning(shard: number, count: number): string | null {
	if (count <= PEOPLE_SHARD_WARN_AT) return null;
	return `[sitemap] people shard ${shard} holds ${count} URLs, over ${PEOPLE_SHARD_WARN_AT} of the ${MAX_URLS_PER_SITEMAP} ceiling. Raise PEOPLE_SITEMAP_SHARD_COUNT.`;
}

export const PEOPLE_SITEMAP_BAND_START = 1 + US_STATE_CODES.length;

export function getSitemapIds(): { id: number }[] {
	const ids: { id: number }[] = [{ id: 0 }];
	for (let i = 0; i < US_STATE_CODES.length; i++) {
		ids.push({ id: i + 1 });
	}
	for (let i = 0; i < PEOPLE_SITEMAP_SHARDS.length; i++) {
		ids.push({ id: PEOPLE_SITEMAP_BAND_START + i });
	}
	return ids;
}

const GP_API_BASE =
	process.env['GP_API_BASE_URL'] ??
	process.env['NEXT_PUBLIC_API_BASE'] ??
	'https://gp-api.goodparty.org';

const GP_API_ELECTIONS_BASE = `${GP_API_BASE.replace(/\/$/, '')}/v1/elections`;

/** Next.js data-cache tag for the /people sitemap upstream fetches. Bust via revalidateTag. */
export const PEOPLE_SITEMAP_CACHE_TAG = 'people-sitemap';

export type CountyPlace = { slug?: string; name?: string; mtfcc?: string; updatedAt?: string };
export type CityPlace = { slug?: string; countyName?: string; name?: string; mtfcc?: string; updatedAt?: string };
export type RaceEntry = { slug?: string; positionLevel?: string; updatedAt?: string };

export function normalizeName(name: string): string {
	return name.replace(/[.\s''\-]/g, '').toLowerCase();
}

export function stripCountySuffix(name: string): string {
	return stripCountySuffixFromHelpers(name);
}

function dedupeByUrl(entries: MetadataRoute.Sitemap): MetadataRoute.Sitemap {
	const seen = new Set<string>();
	return entries.filter((e) => {
		if (seen.has(e.url)) return false;
		seen.add(e.url);
		return true;
	});
}

/** Splits an array into chunks of at most `size` (size must be > 0). */
export function chunkArray<T>(items: T[], size: number): T[][] {
	if (size <= 0) throw new Error('chunk size must be > 0');
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}
	return chunks;
}

/**
 * `lastModified` distinguishes "unknown" from "absent": `undefined` stamps today
 * (the long-standing default for pages whose freshness we can't source), while
 * an explicit `null` omits the key entirely. The /people band needs the latter —
 * we have no per-person modification date for a page nobody has claimed, and
 * dating 200k+ of them "today" on every hourly rebuild would tell crawlers the
 * whole corpus changes continuously, which is both false and the fastest way to
 * get lastmod ignored site-wide.
 */
function toEntry(
	baseUrl: string,
	path: string,
	priority: number,
	changeFrequency: MetadataRoute.Sitemap[0]['changeFrequency'],
	lastModified?: string | null,
): MetadataRoute.Sitemap[0] {
	return {
		url: `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`,
		...(lastModified === null
			? {}
			: { lastModified: lastModified ?? new Date().toISOString().slice(0, 10) }),
		changeFrequency,
		priority,
	};
}

/**
 * Municipalities found by walking the counties instead of sweeping the state.
 *
 * Connecticut contributes no municipal URL from the state-level sweeps, and adding the
 * town sweep did not change that by a single URL. The data is not missing upstream:
 * `/v1/places?slug=ct/<county>&includeChildren=true` returns the towns carrying a
 * municipal mtfcc, which is why `/elections/ct/fairfield-county` links to 19 towns this
 * band never listed and each of those pages returns 200. Only the state-level path is
 * broken, so ask the counties instead. `getCountyChildPlaces` reads the same hierarchy
 * for the county index pages.
 *
 * See `resolveMunicipalPlaces` for when this runs and why the gate is what it is. Do
 * not make it unconditional without counting the cost — walking every county
 * nationwide is roughly 3,255 extra calls per full sitemap build.
 *
 * `countyName` is set from the county we walked rather than from the child row, so
 * `buildCountyLookups` maps each child back to exactly that county by construction
 * instead of depending on the child carrying a matching `countyName`.
 */
async function fetchMunicipalitiesByCountyWalk(places: CountyPlace[]): Promise<CityPlace[]> {
	const counties = places.filter(p => p.slug && (p.mtfcc ?? '') === 'G4020');

	const childLists = await Promise.all(
		counties.map(async county => {
			// Params kept identical to getPlaceBySlug's known-working call, including
			// the explicit includeRaces=false, rather than only the ones that look
			// necessary.
			const rows = await fetchElectionJson<{
				children?: Array<{ slug?: string; mtfcc?: string }>;
			}>('v1/places', {
				slug: county.slug ?? '',
				includeChildren: 'true',
				includeRaces: 'false',
				placeColumns: 'slug,name,mtfcc,countyName',
			});

			return (rows[0]?.children ?? [])
				.filter(child => child.slug && isCityOrTownMtfcc(child.mtfcc))
				.map(child => ({ slug: child.slug, countyName: county.name }));
		}),
	);

	return childLists.flat();
}

/**
 * The municipal rows for one state: the state sweeps when any of them can actually be
 * placed under a county, plus the county walk when none can.
 *
 * The gate is "did anything map", not "did the sweep return rows", because those are
 * different failures and Connecticut may be either. A row the sweep returns is still
 * dropped by `buildCountyLookups` unless its `countyName` matches a county place, and
 * CT is exactly where that is unreliable: it abolished county government, its
 * county-equivalents were replaced by planning regions in 2022, and its municipal
 * tier came out empty on a preview build that gated on the sweep being empty. Gating
 * on the mapping covers both, and still costs nothing for the 50 states where the
 * sweep maps fine.
 *
 * The extra `buildCountyLookups` call is pure and runs over already-fetched arrays.
 */
async function resolveMunicipalPlaces(
	places: CountyPlace[],
	sweptCities: CityPlace[],
): Promise<CityPlace[]> {
	if (buildCountyLookups(places, sweptCities).citySlugToCountySlug.size > 0) return sweptCities;
	return [...sweptCities, ...(await fetchMunicipalitiesByCountyWalk(places)), ...placeKnownCities(places, sweptCities)];
}

/**
 * The swept cities that are no county's child, each given its county's name so
 * `buildCountyLookups` maps it. Connecticut's cities (`ct/hartford`) are the case; see
 * `knownCountySlugForCity`. Runs only beside the county walk, so the 50 states whose
 * sweep maps are untouched.
 */
export function placeKnownCities(places: CountyPlace[], sweptCities: CityPlace[]): CityPlace[] {
	const countyNameBySlug = new Map(places.flatMap(p => (p.slug && p.name ? [[p.slug.toLowerCase(), p.name] as const] : [])));
	return sweptCities.flatMap(c => {
		const countyName = countyNameBySlug.get(knownCountySlugForCity(c.slug) ?? '');
		return countyName ? [{ ...c, countyName }] : [];
	});
}

/**
 * The Census filler twins ("Beatrice city") that redirect to their city, so the sitemap
 * and the prerendered params stop listing a page that only redirects. Same rule as the
 * city page: `pairCensusCityTwins`, keeping any twin that holds a township's offices, and
 * `pairCensusTownTwins`, folding a Connecticut town only when it holds just its town clerk.
 * The twin's own position pages are untouched and still listed.
 */
export function findMergedCityTwinSlugs(cities: CityPlace[], races: RaceEntry[]): Set<string> {
	const slugs = new Set<string>();
	const racesOf = (twin: CityPlace) => races.filter(r => r.slug?.toLowerCase().startsWith(`${(twin.slug ?? '').toLowerCase()}/`));
	for (const { twin } of pairCensusCityTwins(cities)) {
		if (!hasTownshipRace(racesOf(twin))) slugs.add((twin.slug ?? '').toLowerCase());
	}
	for (const { twin } of pairCensusTownTwins(cities)) {
		if (holdsOnlyTownClerk(racesOf(twin))) slugs.add((twin.slug ?? '').toLowerCase());
	}
	return slugs;
}

export function buildCountyLookups(
	places: CountyPlace[],
	cities: CityPlace[],
): { countyNameToSlug: Map<string, string>; citySlugToCountySlug: Map<string, string> } {
	const countyNameToSlug = new Map<string, string>();
	for (const p of places) {
		if (p.slug && p.name && (p.mtfcc ?? '') === 'G4020') {
			const normalized = normalizeName(stripCountySuffix(p.name));
			countyNameToSlug.set(normalized, p.slug);
		}
	}

	const citySlugToCountySlug = new Map<string, string>();
	for (const c of cities) {
		if (c.slug && c.countyName) {
			const countySlug = countyNameToSlug.get(normalizeName(stripCountySuffix(c.countyName)));
			if (countySlug) citySlugToCountySlug.set(c.slug, countySlug);
		}
	}

	return { countyNameToSlug, citySlugToCountySlug };
}

/**
 * Builds election race sitemap entries.
 *
 * Slug formats from the election API:
 *   2-part  state/position                   → STATE / FEDERAL
 *   3-part  state/county/position            → COUNTY, or LOCAL at county level
 *   3-part  state/city/position              → CITY / LOCAL (city slug in map)
 *   4-part  state/county/city/position       → CITY / LOCAL races whose place slug
 *                                              includes the county (e.g. WI townships)
 *
 * CITY/LOCAL 3-part city slugs: look up county via citySlugToCountySlug to emit the
 * canonical 4-level URL /elections/state/county/city/position.
 * CITY/LOCAL 4-part slugs: the county is already embedded; fall through to the generic
 * branch which emits the URL directly from the prefix.
 * CITY 3-part slugs with no county mapping are skipped (would produce a wrong URL).
 * Any other level on a 3-part slug whose middle segment is a mapped city (Arkansas
 * constables, COUNTY-level) also goes through the county, not into the county slot.
 */
export function buildRaceEntries(
	races: RaceEntry[],
	citySlugToCountySlug: Map<string, string>,
	baseUrl: string,
): MetadataRoute.Sitemap {
	const out: MetadataRoute.Sitemap = [];
	for (const r of races) {
		const path = buildElectionPositionHrefFromRaceSlug(r, {
			citySlugToCountySlug,
			skipUnmappedCity: true,
		});
		if (!path) continue;
		out.push(toEntry(baseUrl, path, 0.7, 'weekly'));
	}
	return out;
}

function dedupeByKey<T>(items: T[], keyFn: (t: T) => string): T[] {
	const seen = new Set<string>();
	const out: T[] = [];
	for (const item of items) {
		const k = keyFn(item);
		if (seen.has(k)) continue;
		seen.add(k);
		out.push(item);
	}
	return out;
}

export type ElectionCountyRouteParam = { state: string; county: string };
export type ElectionCityRouteParam = { state: string; county: string; city: string };
export type ElectionStatePositionRouteParam = { state: string; positionSlug: string };
export type ElectionCountyPositionRouteParam = { state: string; county: string; positionSlug: string };
export type ElectionCityPositionRouteParam = { state: string; county: string; city: string; positionSlug: string };
export type ElectionSubplacePositionRouteParam = {
	state: string;
	county: string;
	city: string;
	subplace: string;
	positionSlug: string;
};

/**
 * Same branching as buildRaceEntries; returns route params for static generation.
 */
export function buildRaceRouteParams(
	races: RaceEntry[],
	citySlugToCountySlug: Map<string, string>,
): {
	statePositionParams: ElectionStatePositionRouteParam[];
	countyPositionParams: ElectionCountyPositionRouteParam[];
	cityPositionParams: ElectionCityPositionRouteParam[];
	subplacePositionParams: ElectionSubplacePositionRouteParam[];
} {
	const statePositionParams: ElectionStatePositionRouteParam[] = [];
	const countyPositionParams: ElectionCountyPositionRouteParam[] = [];
	const cityPositionParams: ElectionCityPositionRouteParam[] = [];
	const subplacePositionParams: ElectionSubplacePositionRouteParam[] = [];

	for (const r of races) {
		if (!r.slug) continue;

		const resolved = resolveElectionPositionFromRaceSlug(r, {
			citySlugToCountySlug,
			skipUnmappedCity: true,
		});
		if (!resolved) continue;

		const { route } = resolved;
		switch (route.level) {
			case 'state':
				statePositionParams.push({ state: route.state, positionSlug: route.positionSlug });
				break;
			case 'county':
				countyPositionParams.push({
					state: route.state,
					county: route.county,
					positionSlug: route.positionSlug,
				});
				break;
			case 'city':
				cityPositionParams.push({
					state: route.state,
					county: route.county,
					city: route.city,
					positionSlug: route.positionSlug,
				});
				break;
			case 'subplace':
				subplacePositionParams.push({
					state: route.state,
					county: route.county,
					city: route.city,
					subplace: route.subplace,
					positionSlug: route.positionSlug,
				});
				break;
		}
	}

	return {
		statePositionParams: dedupeByKey(statePositionParams, (p) => `${p.state}|${p.positionSlug}`),
		countyPositionParams: dedupeByKey(
			countyPositionParams,
			(p) => `${p.state}|${p.county}|${p.positionSlug}`,
		),
		cityPositionParams: dedupeByKey(
			cityPositionParams,
			(p) => `${p.state}|${p.county}|${p.city}|${p.positionSlug}`,
		),
		subplacePositionParams: dedupeByKey(
			subplacePositionParams,
			(p) => `${p.state}|${p.county}|${p.city}|${p.subplace}|${p.positionSlug}`,
		),
	};
}

/**
 * Election route params for one state (aligned with fetchStateElectionSitemapEntries).
 */
export async function fetchStateElectionRouteParams(stateCode: string): Promise<{
	countyParams: ElectionCountyRouteParam[];
	cityParams: ElectionCityRouteParam[];
	statePositionParams: ElectionStatePositionRouteParam[];
	countyPositionParams: ElectionCountyPositionRouteParam[];
	cityPositionParams: ElectionCityPositionRouteParam[];
	subplacePositionParams: ElectionSubplacePositionRouteParam[];
}> {
	const code = stateCode.toUpperCase();

	const [places, cityPlaces, townPlaces, races] = await Promise.all([
		fetchElectionJson<{ slug?: string; mtfcc?: string; name?: string }>('v1/places', {
			state: code,
			placeColumns: 'slug,mtfcc,name',
		}),
		fetchElectionJson<CityPlace>('v1/places', {
			state: code,
			mtfcc: CITY_MTFCC,
			placeColumns: 'slug,countyName,name,mtfcc',
		}),
		fetchElectionJson<CityPlace>('v1/places', {
			state: code,
			mtfcc: TOWN_MTFCC,
			placeColumns: 'slug,countyName,name,mtfcc',
		}),
		// A build should not fail on one upstream blip, so this side degrades to no
		// prerendered position pages for the state; they still render on demand.
		fetchAllStateRaces(code).catch((err: unknown) => {
			console.error(
				`[sitemap] race walk failed for ${code}; prerendering none of its position pages`,
				err instanceof Error ? err.message : String(err),
			);
			return [];
		}),
	]);

	const cities = await resolveMunicipalPlaces(places, [...cityPlaces, ...townPlaces]);

	const { citySlugToCountySlug } = buildCountyLookups(places, cities);
	const mergedTwinSlugs = findMergedCityTwinSlugs(cities, races);

	const countyParams: ElectionCountyRouteParam[] = [];
	const cityParams: ElectionCityRouteParam[] = [];
	for (const p of places) {
		if (!p.slug) continue;
		const mtfcc = p.mtfcc ?? '';
		const segs = p.slug.split('/').filter(Boolean);
		if (mtfcc === 'G4020' && segs.length >= 2) {
			countyParams.push({
				state: segs[0]!.toLowerCase(),
				county: segs.slice(1).join('/').toLowerCase(),
			});
		} else if (mtfcc.startsWith('G54')) {
			if (segs.length >= 3) {
				cityParams.push({
					state: segs[0]!.toLowerCase(),
					county: segs[1]!.toLowerCase(),
					city: segs.slice(2).join('/').toLowerCase(),
				});
			} else if (segs.length >= 2) {
				countyParams.push({
					state: segs[0]!.toLowerCase(),
					county: segs.slice(1).join('/').toLowerCase(),
				});
			}
		}
	}

	for (const c of cities) {
		const countySlug = citySlugToCountySlug.get(c.slug ?? '');
		if (!countySlug || !c.slug || mergedTwinSlugs.has(c.slug.toLowerCase())) continue;
		const citySegment = c.slug.split('/').pop();
		if (!citySegment || looksLikeDistrictSlug(citySegment)) continue;
		const segs = countySlug.split('/').filter(Boolean);
		if (segs.length >= 2) {
			cityParams.push({
				state: segs[0]!.toLowerCase(),
				county: segs.slice(1).join('/').toLowerCase(),
				city: citySegment.toLowerCase(),
			});
		}
	}

	const raceRoute = buildRaceRouteParams(races, citySlugToCountySlug);

	return {
		countyParams: dedupeByKey(countyParams, (x) => `${x.state}|${x.county}`),
		cityParams: dedupeByKey(cityParams, (x) => `${x.state}|${x.county}|${x.city}`),
		statePositionParams: raceRoute.statePositionParams,
		countyPositionParams: raceRoute.countyPositionParams,
		cityPositionParams: raceRoute.cityPositionParams,
		subplacePositionParams: raceRoute.subplacePositionParams,
	};
}

let cachedElectionRouteParams: Promise<{
	countyParams: ElectionCountyRouteParam[];
	cityParams: ElectionCityRouteParam[];
	statePositionParams: ElectionStatePositionRouteParam[];
	countyPositionParams: ElectionCountyPositionRouteParam[];
	cityPositionParams: ElectionCityPositionRouteParam[];
	subplacePositionParams: ElectionSubplacePositionRouteParam[];
}> | null = null;

/**
 * Merged election static params for all states (single fetch per build segment).
 */
export async function getCachedElectionRouteParams(): Promise<{
	countyParams: ElectionCountyRouteParam[];
	cityParams: ElectionCityRouteParam[];
	statePositionParams: ElectionStatePositionRouteParam[];
	countyPositionParams: ElectionCountyPositionRouteParam[];
	cityPositionParams: ElectionCityPositionRouteParam[];
	subplacePositionParams: ElectionSubplacePositionRouteParam[];
}> {
	if (!cachedElectionRouteParams) {
		cachedElectionRouteParams = (async () => {
			// Every build worker runs this walk, and each state fans out into several
			// paged reads. All 51 states at once put about 150 slow race reads on
			// gp-api in one second (2026-10-23 15:14Z) and timed out its pools, so
			// walk a few states at a time.
			const results = await mapWithConcurrency([...US_STATE_CODES], ROUTE_PARAMS_CONCURRENCY, async (c) =>
				fetchStateElectionRouteParams(c),
			);
			return {
				countyParams: dedupeByKey(results.flatMap((r) => r.countyParams), (x) => `${x.state}|${x.county}`),
				cityParams: dedupeByKey(
					results.flatMap((r) => r.cityParams),
					(x) => `${x.state}|${x.county}|${x.city}`,
				),
				statePositionParams: dedupeByKey(
					results.flatMap((r) => r.statePositionParams),
					(p) => `${p.state}|${p.positionSlug}`,
				),
				countyPositionParams: dedupeByKey(
					results.flatMap((r) => r.countyPositionParams),
					(p) => `${p.state}|${p.county}|${p.positionSlug}`,
				),
				cityPositionParams: dedupeByKey(
					results.flatMap((r) => r.cityPositionParams),
					(p) => `${p.state}|${p.county}|${p.city}|${p.positionSlug}`,
				),
				subplacePositionParams: dedupeByKey(
					results.flatMap((r) => r.subplacePositionParams),
					(p) => `${p.state}|${p.county}|${p.city}|${p.subplace}|${p.positionSlug}`,
				),
			};
		})();
	}
	return cachedElectionRouteParams;
}

/**
 * Strict variants for the /people band.
 *
 * The soft helpers above degrade a failed upstream to `[]`, which is right for a
 * band whose worst case is a few missing election URLs. It is wrong here. This
 * band's inputs are a whole-table enumeration and a privacy exclusion list, and
 * an empty-on-failure read of either is indistinguishable from a real answer:
 * one transient 5xx on a single state sweep would publish a sitemap missing that
 * state's people while claiming to be complete, and a non-200 from the removal
 * list would advertise every person who asked to be delisted. Both failures are
 * silent and both look exactly like success.
 *
 * So these throw. The shard then fails rather than serving a wrong answer, which
 * is the recoverable direction: a crawler retries, and the previous good sitemap
 * stays cached until it does.
 */
async function fetchGpApiJsonOrThrow<T>(path: string, tags?: readonly string[]): Promise<T[]> {
	const url = `${GP_API_BASE.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
	let data: unknown;
	try {
		data = await fetchGpApiJsonCached(url, { revalidate: 3600, ...(tags ? { tags } : {}) });
	} catch (err) {
		if (err instanceof ElectionApiError) throw new Error(`[sitemap] gp-api ${err.status} ${url}`);
		throw err;
	}
	if (!Array.isArray(data)) throw new Error(`[sitemap] gp-api non-array body ${url}`);
	return data as T[];
}

/**
 * Page size for every election list walk: gp-api's largest page.
 *
 * gp-api pages every election list and answers only the first 1,000 rows when
 * not asked for a page. The cap is silent: an unpaged `?state=PA` simply stops,
 * which is how 15 state shards once sat at exactly 1,000 position URLs, with
 * every office past the cut rendering fine but never advertised or
 * prerendered.
 */
export const RACE_PAGE_SIZE = 5000;

/** A runaway guard: 200,000 rows per read, far past any real state. */
const MAX_RACE_PAGES = 40;

/**
 * Every row of one gp-api election list, walked page by page (`page` is
 * 1-based), or the status of the first page that failed.
 *
 * A 404 is how gp-api says there is nothing (more) to read: on page 1 the read
 * has no rows, and after page 1 the walk is done.
 */
async function fetchElectionPages<T>(
	path: string,
	params: Record<string, string>,
	tags?: readonly string[],
): Promise<{ ok: true; rows: T[] } | { ok: false; error: string }> {
	const rows: T[] = [];
	for (let page = 1; page <= MAX_RACE_PAGES; page++) {
		const search = new URLSearchParams({
			...params,
			page: String(page),
			pageSize: String(RACE_PAGE_SIZE),
		}).toString();
		const url = `${GP_API_ELECTIONS_BASE}/${path.replace(/^\/?v1\//, '')}?${search}`;
		const result = await fetchElectionApiJsonCached(url, tags);
		if (!result.ok) {
			if (result.status === 404) return { ok: true, rows };
			return { ok: false, error: `[sitemap] Election API ${result.status} ${url}` };
		}
		if (!Array.isArray(result.json)) return { ok: false, error: `[sitemap] Election API non-array body ${url}` };
		const pageRows = result.json as T[];
		rows.push(...pageRows);
		if (pageRows.length < RACE_PAGE_SIZE) return { ok: true, rows };
	}
	return { ok: false, error: `[sitemap] ${path} exceeded ${MAX_RACE_PAGES} pages of ${RACE_PAGE_SIZE}` };
}

async function fetchElectionJsonOrThrow<T>(
	path: string,
	params: Record<string, string>,
	tags?: readonly string[],
): Promise<T[]> {
	const result = await fetchElectionPages<T>(path, params, tags);
	if (!result.ok) throw new Error(result.error);
	return result.rows;
}

/**
 * Every race in a state. A failed page throws instead of returning what it has:
 * a partial walk looks exactly like a complete one, which is how the cap went
 * unnoticed for three months. A state with no races at all is an empty list.
 *
 * gp-api pages /races by distinct slug and can return more rows than slugs, so
 * a last page may still be a full page of rows. Stopping on row count then
 * costs one extra, empty page, and never stops the walk early.
 */
async function fetchAllStateRaces(code: string, withUpdatedAt = false): Promise<RaceEntry[]> {
	return fetchElectionJsonOrThrow<RaceEntry>('v1/races', {
		state: code,
		raceColumns: withUpdatedAt ? 'slug,positionLevel,updatedAt' : 'slug,positionLevel',
	});
}

async function fetchElectionJson<T>(
	path: string,
	params: Record<string, string>,
	tags?: readonly string[],
): Promise<T[]> {
	try {
		const result = await fetchElectionPages<T>(path, params, tags);
		if (!result.ok) {
			console.error(result.error);
			return [];
		}
		return result.rows;
	} catch (err) {
		console.error('[sitemap] Election API fetch failed', path, err instanceof Error ? err.message : String(err));
		return [];
	}
}

/**
 * Fetches main sitemap entries from Sanity (parallel) and returns MetadataRoute.Sitemap shape.
 * Tag-based revalidation: webhook revalidateTag(body._type) invalidates these fetches.
 */
export async function fetchMainSitemapEntries(baseUrl: string): Promise<MetadataRoute.Sitemap> {
	const entries: MetadataRoute.Sitemap = [];

	const [singletons, landingAndPolicySlugs, articles, categorySlugs, topicSlugs, glossaryTerms, faqs] =
		await Promise.all([
			sanityClient.fetch<{
				home: string | null;
				blog: string | null;
				contact: string | null;
				glossary: string | null;
			}>(
				`{
					"home": *[_type=="goodpartyOrg_home" && seo.field_noIndex != true][0]._id,
					"blog": *[_type=="goodpartyOrg_allArticles" && seo.field_noIndex != true][0]._id,
					"contact": *[_type=="goodpartyOrg_contact" && seo.field_noIndex != true][0]._id,
					"glossary": *[_type=="goodpartyOrg_glossary" && seo.field_noIndex != true][0]._id
				}`,
				{},
				{ next: { tags: ['goodpartyOrg_home', 'goodpartyOrg_allArticles', 'goodpartyOrg_contact', 'goodpartyOrg_glossary'] } },
			),
			// `seo.field_noIndex != true` keeps A/B variants, internal drafts and
			// thank-you pages out. Marketing marks them in Studio, the page renders
			// `noindex` from the same flag (StructureMetaData), and a sitemap that
			// still listed them would only trade one Search Console report for
			// "Submitted URL marked noindex" — the same trap as the glossary letter
			// pages below. `!= true` rather than `== false` because the flag is
			// absent on every page nobody has touched.
			//
			// Every query in this block carries the guard, because the toggle is
			// rendered by the shared StructureMetaData rather than per document
			// type: the moment one query here skips it, that type can render
			// `noindex` and still be advertised. `faq` is the one exception — its
			// schema has no SEO group, so there is no flag to read.
			sanityClient.fetch<Array<{ slug: string | null }>>(
				`*[_type in ["goodpartyOrg_landingPages","policy"] && seo.field_noIndex != true][]{"slug": select(_type == "goodpartyOrg_landingPages" => detailPageOverviewNoHero.field_slug, _type == "policy" => policyOverview.field_slug)}`,
				{},
				{ next: { tags: ['goodpartyOrg_landingPages', 'policy'] } },
			),
			sanityClient.fetch<Array<{ slug: string | null; updatedAt?: string }>>(
				`*[_type == "article" && seo.field_noIndex != true][]{"slug": editorialOverview.field_slug, "updatedAt": editorialOverview.field_lastUpdated}`,
				{},
				{ next: { tags: ['article'] } },
			),
			sanityClient.fetch<Array<string | null>>(
				`*[_type == "categories" && seo.field_noIndex != true][].tagOverview.field_slug`,
				{},
				{ next: { tags: ['categories'] } },
			),
			sanityClient.fetch<Array<string | null>>(
				`*[_type == "topics" && seo.field_noIndex != true][].tagOverview.field_slug`,
				{},
				{ next: { tags: ['topics'] } },
			),
			sanityClient.fetch<Array<{ slug: string | null }>>(
				`*[_type == "glossary" && seo.field_noIndex != true][]{"slug": glossaryTermOverview.field_slug}`,
				{},
				{ next: { tags: ['glossary'] } },
			),
			sanityClient.fetch<Array<{ _id: string; _updatedAt?: string; faqOverview?: { field_question?: string } }>>(
				allFaqsQuery,
				{},
				{ perspective: 'published', next: { tags: ['faq'] } },
			),
		]);

	if (singletons.home) entries.push(toEntry(baseUrl, '/', 1.0, 'monthly'));
	if (singletons.blog) entries.push(toEntry(baseUrl, '/blog', 1.0, 'monthly'));
	if (singletons.contact) entries.push(toEntry(baseUrl, '/contact', 1.0, 'monthly'));
	if (singletons.glossary) entries.push(toEntry(baseUrl, '/political-terms', 1.0, 'monthly'));

	for (const { slug } of landingAndPolicySlugs) {
		if (slug) entries.push(toEntry(baseUrl, `/${slug}`, 1.0, 'monthly'));
	}

	for (const a of articles) {
		if (a.slug) {
			entries.push(toEntry(baseUrl, `/blog/article/${a.slug}`, 0.7, 'monthly', a.updatedAt?.slice(0, 10)));
		}
	}

	for (const slug of categorySlugs) {
		if (slug) entries.push(toEntry(baseUrl, `/blog/section/${slug}`, 0.7, 'weekly'));
	}

	for (const slug of topicSlugs) {
		if (slug) entries.push(toEntry(baseUrl, `/blog/tag/${slug}`, 0.7, 'weekly'));
	}

	// Term pages only. The letter pages (/political-terms/a) render `noindex,
	// follow` because they are the A–Z menu rather than content meant to rank,
	// and advertising a noindex URL here would only swap one Search Console
	// report for "Submitted URL marked noindex".
	for (const t of glossaryTerms) {
		if (t.slug) entries.push(toEntry(baseUrl, `/political-terms/${t.slug}`, 0.6, 'monthly'));
	}

	for (const { slug, faq } of getFaqSitemapEntries(faqs)) {
		entries.push(
			toEntry(baseUrl, `${FAQ_BASE_PATH}/${slug}`, 0.6, 'monthly', faq._updatedAt?.slice(0, 10)),
		);
	}

	return dedupeByUrl(entries);
}

/**
 * Fetches state election sitemap entries (places + races) from Election API.
 *
 * City-level races and city listing pages are included by fetching municipal places
 * (both CITY_MTFCC and TOWN_MTFCC) with countyName, building a citySlug->countySlug
 * lookup, and emitting correct 4-level URLs
 * (/elections/[state]/[county]/[city]/position/[positionSlug]).
 */
/**
 * States whose election shard carries a real lastmod instead of the request date.
 *
 * Illinois only, on purpose: this is a measured test (gp-seo registry
 * wi-20261218-r01). OptimizeTrack reads the Illinois pages against the other
 * states as an untouched control, so every other shard must keep sending exactly
 * what it sent before. Add a state here only once the Illinois read is in.
 */
export const HONEST_LASTMOD_STATES: ReadonlySet<string> = new Set(['IL']);

function isoDay(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const day = value.slice(0, 10);
	return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;
}

/**
 * Dates each entry by the data behind it rather than by today.
 *
 * `dated` pairs a site path with the `updatedAt` of the row that renders it: an
 * office page with its race rows, a county, district or city page with its place
 * row. A page's lastmod is the newest date of its own rows and of every dated
 * path beneath it, so a county page moves when one of its offices does and the
 * state hub moves when anything in the state does. A page with no dated row at
 * or under it gets no lastmod at all (`null`), never today: stamping every URL
 * with the request date is the bug this replaces, and it teaches crawlers to
 * ignore the field.
 */
export function applyHonestLastmod(
	entries: MetadataRoute.Sitemap,
	baseUrl: string,
	dated: ReadonlyArray<readonly [path: string, updatedAt: string | undefined]>,
): MetadataRoute.Sitemap {
	const newest = new Map<string, string>();
	const bump = (key: string, day: string) => {
		const prev = newest.get(key);
		if (!prev || day > prev) newest.set(key, day);
	};
	for (const [rawPath, updatedAt] of dated) {
		const day = isoDay(updatedAt);
		if (!day) continue;
		const segments = rawPath.toLowerCase().split('/').filter(Boolean);
		for (let i = 1; i <= segments.length; i++) bump(`/${segments.slice(0, i).join('/')}`, day);
	}
	const origin = baseUrl.replace(/\/$/, '');
	return entries.map((e) => {
		const path = (e.url.startsWith(origin) ? e.url.slice(origin.length) : e.url).toLowerCase().replace(/\/$/, '');
		const { lastModified: _today, ...rest } = e;
		const day = newest.get(path);
		return day ? { ...rest, lastModified: day } : rest;
	});
}

export async function fetchStateElectionSitemapEntries(
	stateCode: string,
	baseUrl: string,
): Promise<MetadataRoute.Sitemap> {
	const entries: MetadataRoute.Sitemap = [];
	const code = stateCode.toUpperCase();

	// Only the honest-lastmod states ask for updatedAt, so every other shard's
	// upstream reads (and their cache keys) stay exactly as they were.
	const honest = HONEST_LASTMOD_STATES.has(code);
	const withDate = (columns: string) => (honest ? `${columns},updatedAt` : columns);

	const [places, cityPlaces, townPlaces, races] = await Promise.all([
		fetchElectionJson<CountyPlace>('v1/places', {
			state: code,
			placeColumns: withDate('slug,mtfcc,name'),
		}),
		fetchElectionJson<CityPlace>('v1/places', {
			state: code,
			mtfcc: CITY_MTFCC,
			placeColumns: withDate('slug,countyName,name,mtfcc'),
		}),
		fetchElectionJson<CityPlace>('v1/places', {
			state: code,
			mtfcc: TOWN_MTFCC,
			placeColumns: withDate('slug,countyName,name,mtfcc'),
		}),
		fetchAllStateRaces(code, honest),
	]);

	// Towns (TOWN_MTFCC) are a separate code from cities (CITY_MTFCC), and where the
	// town or township is the primary local unit — New England, and the Midwest
	// township states — a CITY_MTFCC-only query returns a small fraction of the
	// municipalities. This asked for G4110 alone, which left those pages out of both
	// this sitemap and the prerendered params even though they render and their
	// county pages link to them. A place carries one mtfcc, so the two queries are
	// disjoint and concatenating cannot double-count.
	//
	// Neither sweep places Connecticut, whose municipal rows carry a planning region
	// for countyName — see fetchMunicipalitiesByCountyWalk, which picks the towns up
	// from the counties instead, and placeKnownCities for its cities.
	const cities = await resolveMunicipalPlaces(places, [...cityPlaces, ...townPlaces]);

	const { citySlugToCountySlug } = buildCountyLookups(places, cities);
	const mergedTwinSlugs = findMergedCityTwinSlugs(cities, races);

	// The state's own index page. It is not in `places` — the place rows are the
	// counties, districts and cities *inside* the state — so nothing below emits
	// it, and for a long time all 51 of these pages were missing from every shard
	// while every tier under them was listed. Lowercased to match the
	// self-referencing canonical in src/app/elections/[state]/page.tsx.
	entries.push(toEntry(baseUrl, `/elections/${code.toLowerCase()}`, 0.8, 'weekly'));

	for (const p of places) {
		if (!p.slug) continue;
		const mtfcc = p.mtfcc ?? '';
		if (mtfcc === 'G4020' || mtfcc.startsWith('G54')) {
			entries.push(toEntry(baseUrl, `/elections/${p.slug}`, 0.7, 'weekly'));
		}
	}

	for (const c of cities) {
		const countySlug = citySlugToCountySlug.get(c.slug ?? '');
		if (!countySlug || !c.slug || mergedTwinSlugs.has(c.slug.toLowerCase())) continue;
		const citySegment = c.slug.split('/').pop();
		if (!citySegment || looksLikeDistrictSlug(citySegment)) continue;
		entries.push(toEntry(baseUrl, `/elections/${countySlug}/${citySegment}`, 0.7, 'weekly'));
	}

	entries.push(...buildRaceEntries(races, citySlugToCountySlug, baseUrl));

	const deduped = dedupeByUrl(entries);
	if (!honest) return deduped;

	const dated: Array<readonly [string, string | undefined]> = [];
	for (const p of places) if (p.slug) dated.push([`/elections/${p.slug}`, p.updatedAt]);
	for (const c of cities) {
		const countySlug = citySlugToCountySlug.get(c.slug ?? '');
		const citySegment = c.slug?.split('/').pop();
		if (countySlug && citySegment) dated.push([`/elections/${countySlug}/${citySegment}`, c.updatedAt]);
	}
	for (const r of races) {
		const path = buildElectionPositionHrefFromRaceSlug(r, { citySlugToCountySlug, skipUnmappedCity: true });
		if (path) dated.push([path.startsWith('/') ? path : `/${path}`, r.updatedAt]);
	}
	return applyHonestLastmod(deduped, baseUrl, dated);
}

type PeopleSitemapPerson = { id?: string; slug?: string | null };

type PersonEnumeration = {
	persons: PeopleSitemapPerson[];
	/** personIds the civics feeds give a named office or race — see fetchAllPersons. */
	personIdsWithOffice: Set<string>;
};

type PeopleSitemapData = PersonEnumeration & {
	/** personId → updatedAt, for the published subset only; also marks "claimed". */
	updatedByPersonId: Map<string, string | undefined>;
	/** personIds whose page must never be advertised — see the loader for why. */
	unlistedPersonIds: Set<string>;
};

/**
 * Ids per `?ids=` lookup.
 *
 * election-api's own documented cap is 500, but that is unreachable: the filter
 * is a query parameter, and 500 comma-encoded uuids is a ~19.5KB query string,
 * which the gateway rejects with a 414 before the service ever sees it (measured
 * — 300 ids / ~11.8KB still answers 200). This sits under the classic 8KB
 * request-line limit so it survives any proxy in front of the API, at the cost
 * of more, smaller round trips.
 */
const PERSON_ID_BATCH = 150;

/**
 * Cap on concurrent upstream requests while enumerating the person table.
 * A full sweep is ~150 calls; firing them at once buys nothing (each returns in
 * well under a second) and risks starving the same election-api that is serving
 * live page renders.
 */
const ENUMERATION_CONCURRENCY = 8;

/** States walked at once for the build's election route params. */
const ROUTE_PARAMS_CONCURRENCY = 4;

/** Projected row from the candidacy / officeholder sweeps in fetchAllPersons. */
type LinkedFeedRow = {
	personId?: string;
	positionName?: string | null;
	officeTitle?: string | null;
};

async function mapWithConcurrency<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length) as R[];
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (let i = next++; i < items.length; i = next++) {
			results[i] = await fn(items[i] as T);
		}
	});
	await Promise.all(workers);
	return results;
}

/**
 * Every person with a public /people page.
 *
 * election-api offers no pagination and no count on `GET /v1/persons` — the
 * query schema is strict, so `limit`/`offset` are 400s — which leaves `state`
 * as the only bounded way to walk the table. A state sweep alone is NOT
 * complete: `Person.state` is nullable, and the people carrying no state are
 * unreachable through it (~8% of the corpus, 17k of 216k when this was written)
 * because there is no way to ask for `state IS NULL`.
 *
 * The upstream mart used to define the Person table as "people with a candidacy
 * or office term", which made the candidacy and officeholder feeds — both of
 * which DO carry a usable state — name every person that exists. Unioning their
 * personIds and resolving anything the sweep missed back through the 500-id
 * batch filter closed the gap exactly.
 *
 * That invariant no longer holds: 132,015 Person rows have neither, most of
 * them created from a gp-api account rather than from BallotReady. They are
 * unreachable by every filter here, since the sweep cannot see them (their
 * `state` is often spelled out, and there is no way to ask for `state IS NULL`)
 * and they appear in no linked feed. Unpublished that is harmless — they are
 * thin and belong out of the sitemap — so the gap is closed only where it
 * matters, by seeding the id batch with the published ids (`seedPersonIds`).
 *
 * If election-api ever grows a cursor or a dedicated enumeration feed, this
 * whole dance collapses into a single paged read.
 *
 * The candidacy and officeholder sweeps double as the thinness signal. They are
 * already walked for the union above, and they are the same two feeds the
 * profile renderer resolves an office from, so asking them for the position
 * name alongside the personId answers "does this person's page have anything on
 * it" for the whole corpus at the cost of one extra projected column — rather
 * than 216k profile loads.
 */
async function fetchAllPersons(
	seedPersonIds: readonly string[] = [],
): Promise<PersonEnumeration> {
	const tags = [PEOPLE_SITEMAP_CACHE_TAG];
	const states = [...US_STATE_CODES];
	const byId = new Map<string, PeopleSitemapPerson>();

	const sweeps = await mapWithConcurrency(states, ENUMERATION_CONCURRENCY, async (state) =>
		fetchElectionJsonOrThrow<PeopleSitemapPerson>(
			'v1/persons',
			{ state, columns: 'id,slug' },
			tags,
		),
	);
	for (const rows of sweeps) {
		for (const person of rows) {
			if (person.id) byId.set(person.id.toLowerCase(), person);
		}
	}

	// Columns differ per feed because the two models name the office differently:
	// a candidacy carries only positionName, an office term can carry either that
	// or officeTitle (the renderer reads both, so the sitemap has to as well).
	//
	// Both projections are checked against election-api at origin/main: each
	// endpoint's Zod schema takes a param literally named `columns` and validates
	// it against an allow-list built from the Prisma scalar-field enum, so a name
	// this service does not have is a 400 rather than a silently ignored filter —
	// and `personId`, `positionName` and `officeTitle` are all scalars on those
	// two models (candidacies.schema.ts, officeHolders.schema.ts). The schemas
	// are `.strict()`, which is why the param is `columns` here and the
	// `placeColumns`/`raceColumns` used elsewhere in this file would 400.
	const linkedFeeds: { path: string; state: string; columns: string }[] = states.flatMap(
		(state) => [
			{ path: 'v1/candidacies', state, columns: 'personId,positionName' },
			{ path: 'v1/officeholders', state, columns: 'personId,positionName,officeTitle' },
		],
	);
	const linked = await mapWithConcurrency(
		linkedFeeds,
		ENUMERATION_CONCURRENCY,
		async ({ path, state, columns }) =>
			fetchElectionJsonOrThrow<LinkedFeedRow>(path, { state, columns }, tags),
	);
	const unseen = new Set<string>();
	const personIdsWithOffice = new Set<string>();
	for (const rows of linked) {
		for (const row of rows) {
			const id = row.personId?.toLowerCase();
			if (!id) continue;
			if (hasText(row.positionName) || hasText(row.officeTitle)) personIdsWithOffice.add(id);
			if (!byId.has(id)) unseen.add(id);
		}
	}

	// Published people are resolved by id rather than trusted to the sweeps.
	//
	// Both the state sweep and the linked feeds filter on `state`, and neither
	// reaches this cohort: `Person.state` holds a spelled-out `Minnesota` for
	// rows the ETL creates from a gp-api account (24,619 of them, none with a
	// candidacy or office term), so no `?state=<code>` sweep returns them, and
	// having no civics rows there is nothing in the linked feeds to rescue them
	// with. Unpublished, that is the right answer — they are thin and belong out
	// of the sitemap. Published, it is not: the page renders `index`, and
	// dropping it here is the one direction this band is not allowed to take.
	// Four published profiles were already missing when this was written.
	//
	// Seeding by id sidesteps the spelling entirely, so this stays correct even
	// if the mart never normalizes. An id with no spine row simply resolves to
	// nothing, exactly as an unmatched linked-feed id does today.
	for (const id of seedPersonIds) {
		if (!byId.has(id)) unseen.add(id);
	}

	const batches = await mapWithConcurrency(
		chunkArray([...unseen], PERSON_ID_BATCH),
		ENUMERATION_CONCURRENCY,
		async (ids) =>
			fetchElectionJsonOrThrow<PeopleSitemapPerson>(
				'v1/persons',
				{ ids: ids.join(','), columns: 'id,slug' },
				tags,
			),
	);
	for (const rows of batches) {
		for (const person of rows) {
			if (person.id) byId.set(person.id.toLowerCase(), person);
		}
	}

	return { persons: [...byId.values()], personIdsWithOffice };
}

let cachedPeopleSitemapData: Promise<PeopleSitemapData> | null = null;

/**
 * Clears the process-local in-flight Promise (same instance only).
 * Pair with revalidateTag(PEOPLE_SITEMAP_CACHE_TAG) so other instances hit a
 * fresh Next.js data cache on next access. Used by revalidate-person and tests.
 */
export function clearPeopleSitemapCache(): void {
	cachedPeopleSitemapData = null;
}

/**
 * Shared gp-api + election-api lookup for the /people sitemap band.
 * Concurrent shard callers share one in-flight Promise; once it settles the
 * module slot clears so the next access goes through the tagged Next.js data
 * cache (mirrors Sanity sitemap revalidateTag busting).
 */
async function getCachedPeopleSitemapData(): Promise<PeopleSitemapData> {
	if (!cachedPeopleSitemapData) {
		const load = (async (): Promise<PeopleSitemapData> => {
			// The two gp-api feeds are one small request each and settle long before
			// the 153-request enumeration would; awaiting them first costs a round
			// trip and buys the published ids, which the enumeration needs as seeds.
			const [published, unlisted] = await Promise.all([
				fetchGpApiJsonOrThrow<{ personId?: string; updatedAt?: string }>(
					'v1/public-person-profiles/published',
					[PEOPLE_SITEMAP_CACHE_TAG],
				),
				fetchGpApiJsonOrThrow<{ personId?: string }>('v1/public-person-profiles/unlisted', [
					PEOPLE_SITEMAP_CACHE_TAG,
				]),
			]);

			const updatedByPersonId = new Map<string, string | undefined>();
			for (const row of published) {
				if (row.personId) updatedByPersonId.set(row.personId.toLowerCase(), row.updatedAt);
			}

			const enumeration = await fetchAllPersons([...updatedByPersonId.keys()]);

			// Two different reasons, one consequence: a person with a privacy removal
			// on record renders noindex, and a person whose owner deleted their
			// profile gets a 410 from gp-api and so has no page at all. gp-api
			// collapses both into this feed because the sitemap only cares about the
			// consequence.
			const unlistedPersonIds = new Set<string>();
			for (const row of unlisted) {
				if (row.personId) unlistedPersonIds.add(row.personId.toLowerCase());
			}

			return { updatedByPersonId, unlistedPersonIds, ...enumeration };
		})();
		cachedPeopleSitemapData = load;
		// Settle via two-arg `then`, not `finally`: the upstream reads throw now, and
		// `finally` returns a promise that re-raises the rejection with nobody
		// attached to it — an unhandled rejection that can take the server down
		// depending on the runtime's policy. Handling both arms here keeps the
		// rejection observable only to the shard awaiting it, which is where it
		// belongs. Clearing the slot on failure also means a transient outage costs
		// one failed shard rather than pinning the band broken.
		const settle = (): void => {
			if (cachedPeopleSitemapData === load) {
				cachedPeopleSitemapData = null;
			}
		};
		load.then(settle, settle);
	}
	return cachedPeopleSitemapData;
}

/**
 * Sitemap entries for the public /people band — every person with a page, not
 * just the claimed ones.
 *
 * election-api owns the authoritative, unique `Person.slug` that is the
 * canonical URL, so a person with no spine row has no page and is skipped.
 * gp-api contributes the two per-person facts it alone knows: which people have
 * published (worth a higher priority and a real lastmod) and which must not be
 * listed at all.
 *
 * Unlisted people are dropped rather than downranked, because in both cases the
 * URL is one we should not be handing to a crawler: a privacy removal renders
 * `noindex`, so advertising it contradicts the page's own directive and points
 * crawlers at someone who asked to be left alone, and an owner-deleted profile
 * has no page to reach at all — gp-api answers 410 and the route 404s.
 *
 * People whose civics feeds name no office are dropped for the same reason at
 * one remove: their page renders `noindex` (see isThinProfile) because it has
 * no content to tell it apart from every other one, and a sitemap that keeps
 * advertising them would simply trade "Duplicate, Google chose different
 * canonical" for "Submitted URL marked noindex".
 *
 * That test is a projection of the renderer's, not a copy of it — the sitemap
 * sees offices and claims but not photos, links or bios. The asymmetry runs one
 * way only, and it is worth being precise about why, because the argument is
 * not "an office implies an office".
 *
 * Harmful direction (advertise a URL that renders `noindex`) — impossible. This
 * band lists a person only when gp-api says they published, which makes the
 * view `claimed` and short-circuits isThinProfile, or when some row on the
 * candidacy/officeholder sweeps named an office. In that second case the
 * renderer's escape hatch is `recentExperience`, not `officeName`:
 * buildRecentExperience emits a row for every office term and every candidacy
 * carrying a positionName, which is exactly the set these sweeps see, so
 * `hasPublicRecord` holds even when the one candidacy `primaryCandidacy` picked
 * happens to be the unnamed one. peopleProfile.test.ts pins that link.
 *
 * Benign direction (drop a URL the renderer would index) — real, and accepted.
 * A person can be dropped here and indexed there in three shapes: an office
 * term with dates but no title at all (the sweeps see no name; the renderer
 * still lists a dated "Public office" row), a photo/bio/link with no office,
 * and a civics row whose own `state` column is null so no `?state=` sweep
 * reaches it. The cost is the sitemap entry, not the indexing: the page still
 * renders `index` and is still linked from the profile and election interlinks,
 * so a crawler finds it anyway. The reverse would put us straight into
 * "Submitted URL marked noindex", which is the report we are trying to leave.
 *
 * Upstream fetches are shared across shards via getCachedPeopleSitemapData.
 */
export async function fetchPeopleSitemapEntries(
	baseUrl: string,
	shard?: number,
): Promise<MetadataRoute.Sitemap> {
	const { updatedByPersonId, unlistedPersonIds, persons, personIdsWithOffice } =
		await getCachedPeopleSitemapData();

	const entries: MetadataRoute.Sitemap = [];
	for (const p of persons) {
		if (!p.id || !p.slug) continue;
		const personId = p.id.toLowerCase();
		if (unlistedPersonIds.has(personId)) continue;
		if (!updatedByPersonId.has(personId) && !personIdsWithOffice.has(personId)) continue;
		// When a shard is requested, only emit people who fall in it. Compared
		// against `undefined` rather than tested for truthiness, because shard 0
		// is a real shard and `if (shard)` would quietly serve it the whole corpus.
		if (shard !== undefined && peopleShardForPersonId(p.id) !== shard) continue;
		const canonicalSlug = buildPersonSlugFromBase(p.slug, p.id);
		const published = updatedByPersonId.has(personId);
		entries.push(
			toEntry(
				baseUrl,
				`/people/${canonicalSlug}`,
				// A claimed page carries owner-authored content; an unclaimed one is
				// the civics spine alone. The split tells crawlers which half of the
				// corpus to spend budget on first.
				published ? 0.7 : 0.5,
				'weekly',
				published ? (updatedByPersonId.get(personId)?.slice(0, 10) ?? null) : null,
			),
		);
	}
	const deduped = dedupeByUrl(entries);
	/**
	 * The band's size is set by the upstream person table, not by anything in
	 * this repo, so it can cross the protocol ceiling with no code change and no
	 * failing test. Warning at 80% puts the signal in the Vercel logs while there
	 * is still a fifth of the file spare; the fix is to raise
	 * PEOPLE_SITEMAP_SHARD_COUNT, which grows the band on the end and leaves
	 * every existing shard id serving.
	 */
	if (shard !== undefined) {
		const warning = peopleShardSizeWarning(shard, deduped.length);
		if (warning) console.warn(warning);
	}
	return deduped;
}


import { displayPlaceName, independentCityBaseName } from '~/lib/placeDisplayName';
import type {
	CandidacyItem,
	DistrictNameItem,
	DistrictTypeItem,
	FeaturedCity,
	FeaturedCityCard,
	FindByRaceIdResponse,
	PlaceItem,
	PlaceWithFacts,
	PositionDetail,
	RaceDetail,
	RaceNode,
} from '~/types/elections';
import type { PersonItem, PersonOfficeHolder, PublicPersonProfile, VoterDensity } from '~/types/people';
import {
	buildElectionPositionHrefFromRaceSlug,
	buildSubplaceRaceSlug,
	canonicalizeCountyEquivalentName,
	FEATURED_CITY_RACE_COLUMNS,
	normalizeCandidateLookupName,
	rankFeaturedCities,
	PLACE_RACE_COLUMNS,
	stripCountySuffix,
} from '~/lib/electionsHelpers';
import { ELECTION_DATA_CACHE_TAG, ElectionApiError, fetchElectionApiJsonCached, fetchGpApiJsonCached } from '~/lib/electionApiFetch';
import { gpApiAuthHeaders } from '~/lib/electionApiAuth';

const GP_API_BASE_URL = process.env['GP_API_BASE_URL'] ?? process.env['NEXT_PUBLIC_API_BASE'] ?? 'https://gp-api.goodparty.org';

const GP_API_ELECTIONS_BASE_URL = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/elections`;

const CACHE_OPTIONS = { next: { revalidate: 3600 } } satisfies RequestInit;

/** MTFCC for county / county-equivalent places (e.g. District of Columbia). */
export const COUNTY_MTFCC = 'G4020';

/** MTFCC for incorporated places (cities, towns). */
export const CITY_MTFCC = 'G4110';
export const TOWN_MTFCC = 'G4040';

/** True for incorporated places (cities, towns) used as county child localities. */
export function isCityOrTownMtfcc(mtfcc?: string): boolean {
	return mtfcc === CITY_MTFCC || mtfcc === TOWN_MTFCC;
}

/**
 * The county of each city that election-api cannot place under one.
 *
 * Connecticut's 21 cities come back as `ct/hartford` with a planning region for
 * `countyName` ("Capitol", "Western Connecticut") and the state as their only parent,
 * so neither the county name nor the county's children ever reach them. Their pages
 * rendered, but no sitemap, county page or search led there (Nov 2026). The Census
 * moved Connecticut to planning regions in 2022 and a region spans counties, so the
 * region cannot stand in. The eight historical counties still frame the CT pages and
 * each city lies in one, unchanged since county government ended in 1960. A slug that
 * election-api does not return is never used, so an entry here cannot invent a page.
 */
const CITY_COUNTY_SLUGS: Readonly<Record<string, string>> = {
	'ct/ansonia': 'ct/new-haven-county',
	'ct/bridgeport': 'ct/fairfield-county',
	'ct/bristol': 'ct/hartford-county',
	'ct/danbury': 'ct/fairfield-county',
	'ct/derby': 'ct/new-haven-county',
	'ct/groton': 'ct/new-london-county',
	'ct/hartford': 'ct/hartford-county',
	'ct/meriden': 'ct/new-haven-county',
	'ct/middletown': 'ct/middlesex-county',
	'ct/milford': 'ct/new-haven-county',
	'ct/naugatuck': 'ct/new-haven-county',
	'ct/new-britain': 'ct/hartford-county',
	'ct/new-haven': 'ct/new-haven-county',
	'ct/new-london': 'ct/new-london-county',
	'ct/norwalk': 'ct/fairfield-county',
	'ct/norwich': 'ct/new-london-county',
	'ct/shelton': 'ct/fairfield-county',
	'ct/stamford': 'ct/fairfield-county',
	'ct/torrington': 'ct/litchfield-county',
	'ct/waterbury': 'ct/new-haven-county',
	'ct/west-haven': 'ct/new-haven-county',
};

/** The county slug for a city in `CITY_COUNTY_SLUGS`, or undefined. */
export function knownCountySlugForCity(citySlug: string | undefined): string | undefined {
	return citySlug ? CITY_COUNTY_SLUGS[citySlug.toLowerCase()] : undefined;
}

/** MTFCC codes for school districts (elementary, secondary, unified). */
export const DISTRICT_MTFCCS = ['G5400', 'G5410', 'G5420'] as const;

export function isDistrictMtfcc(mtfcc?: string): boolean {
	return mtfcc?.startsWith('G54') ?? false;
}

const COUNTY_EQUIVALENT_SLUG_SUFFIX_RE = /(?:-county|-parish|-borough|-census-area|-city-and-borough|-city-and-county)$/i;

/** Matches common school / district naming (incl. VT UHSD and supervisory-union phrases). */
const DISTRICT_KEYWORD_RE = /\b(district|schools?|isd|usd|csd|sd|rsu|sau|uhsd)\b|\bsupervisory(?:\s+|-)union\b/i;

export function looksLikeCountySlugSegment(segment: string): boolean {
	return COUNTY_EQUIVALENT_SLUG_SUFFIX_RE.test(segment);
}

export function looksLikeDistrictSlug(segment: string): boolean {
	return DISTRICT_KEYWORD_RE.test(segment);
}

/**
 * Defensive classification for the state-level elections index "districts" list.
 * Some API payloads (notably Maine) attach G54xx to municipality-like slugs; we only
 * keep rows that look district-shaped by slug depth, county-equivalent tail, or
 * district keywords in name/slug.
 */
export function isStateIndexDistrictPlace(place: Pick<PlaceItem, 'name' | 'slug' | 'mtfcc'>): boolean {
	if (!isDistrictMtfcc(place.mtfcc)) return false;
	const slug = (place.slug ?? '').toLowerCase();
	const name = (place.name ?? '').toLowerCase();
	const segments = slug.split('/').filter(Boolean);
	const tail = segments[segments.length - 1] ?? '';

	if (segments.length >= 3) return true;
	if (COUNTY_EQUIVALENT_SLUG_SUFFIX_RE.test(tail)) return true;
	return DISTRICT_KEYWORD_RE.test(name) || DISTRICT_KEYWORD_RE.test(tail);
}

const FETCH_JSON_MAX_RETRIES = 2;

const RETRY_BASE_DELAY_MS = 500;

/**
 * Backoff with jitter. The delays used to be exactly 500ms then 1000ms, so when
 * election-api tipped over every render that had failed re-asked at the same two
 * instants, tripling the load on an already-saturated service — one of the
 * things that deepened the 2026-10-05 outage. Spreading each delay across a
 * window keeps the same average wait without the lockstep.
 */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
	const base = RETRY_BASE_DELAY_MS * (attempt + 1);
	return Math.round(base * (0.5 + random()));
}

async function sleep(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * What a read came back with, keeping "there is nothing" apart from "the read
 * failed". `fetchJson` folds both into `null`, which is right for most callers;
 * `getRaceBySlug` needs the difference, because it skips reads when a race is
 * known not to exist and must not skip them when it merely could not ask.
 */
type JsonOutcome<T> = { kind: 'ok'; data: T } | { kind: 'missing' } | { kind: 'failed' };

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T | null> {
	const outcome = await fetchJsonOutcome<T>(url, options);
	return outcome.kind === 'ok' ? outcome.data : null;
}

async function fetchJsonOutcome<T>(url: string, options?: RequestInit): Promise<JsonOutcome<T>> {
	// Election data: auth + URL-keyed unstable_cache (Authorization must not be in the
	// Next fetch cache key or the shared 1h cache stops hitting across isolates).
	if (url.startsWith(GP_API_ELECTIONS_BASE_URL)) {
		// Forward on-demand revalidation tags (e.g. person:<id>) so cache busts
		// via /api/revalidate-person actually invalidate these cached responses.
		const tags = (options as { next?: { tags?: readonly string[] } } | undefined)?.next?.tags;
		for (let attempt = 0; attempt <= FETCH_JSON_MAX_RETRIES; attempt++) {
			try {
				const result = await fetchElectionApiJsonCached(url, tags);
				if (result.status === 404) return { kind: 'missing' };
				return { kind: 'ok', data: result.json as T };
			} catch (err) {
				// A 4xx is a deterministic answer — retrying just re-asks the same bad
				// question three times and delays the null by 1.5s. Only 5xx and
				// transport errors are worth another attempt.
				if (err instanceof ElectionApiError && err.status < 500) {
					console.error(`[electionsApi] ${err.status} ${url}`);
					return { kind: 'failed' };
				}
				// gp-api sheds machine reads when the election-db budget is full and
				// says so with Retry-After. Re-asking within 1.5s triples the load it
				// just refused (2026-12-01, ENG-11826), so this render goes without.
				if (err instanceof ElectionApiError && err.shed) {
					console.error(`[electionsApi] ${err.status} shed, not retrying ${url}`);
					return { kind: 'failed' };
				}
				console.error(`[electionsApi] attempt ${attempt + 1}`, err);
			}
			if (attempt < FETCH_JSON_MAX_RETRIES) {
				await sleep(retryDelayMs(attempt));
			}
		}
		return { kind: 'failed' };
	}

	// gp-api and other hosts: no token is added here. The one authenticated read
	// that comes this way, public-campaigns, passes gpApiAuthHeaders() and no
	// revalidate, so Next does not cache it at runtime and a per-request OIDC
	// token costs no cache hits. Cached gp-api reads use fetchGpApiJsonCached.
	for (let attempt = 0; attempt <= FETCH_JSON_MAX_RETRIES; attempt++) {
		try {
			const res = await fetch(url, options);
			if (res.status === 404) return { kind: 'missing' };
			if (res.ok) return { kind: 'ok', data: (await res.json()) as T };
			if (res.status === 401 || res.status === 403) {
				console.error(`[electionsApi] gp-api auth failure ${res.status} ${url}; our token (GP_API_SERVICE_TOKEN or Vercel OIDC) is missing, expired, or rejected.`);
				return { kind: 'failed' };
			}
			if (res.status < 500 || (res.status === 503 && res.headers.has('retry-after'))) {
				console.error(`[electionsApi] ${res.status} ${url}`);
				return { kind: 'failed' };
			}
			console.error(`[electionsApi] ${res.status} ${url} (attempt ${attempt + 1})`);
		} catch (err) {
			console.error(`[electionsApi] attempt ${attempt + 1}`, err);
		}
		if (attempt < FETCH_JSON_MAX_RETRIES) {
			await sleep(retryDelayMs(attempt));
		}
	}
	return { kind: 'failed' };
}

/**
 * gp-api's largest page for its list reads (/places, /candidacies,
 * /officeholders). election-api answers these whole; gp-api caps every page
 * at 1,000 rows unless asked, and the cap is silent, so a gp-api read has to
 * walk pages.
 */
export const ELECTION_PAGE_SIZE = 5000;

/** A runaway guard: 200,000 rows for one read, far past any real answer. */
const MAX_ELECTION_PAGES = 40;

/**
 * Every row of one list read, or null when there is no usable answer. gp-api
 * pages every list, and a miss after page 1 ends the walk: /places answers 404,
 * not [], once it runs out of rows, and fetchJson reports that 404 as null.
 */
async function fetchElectionList<T>(path: string, searchParams: URLSearchParams, options?: RequestInit): Promise<T[] | null> {
	const rows: T[] = [];
	for (let page = 1; page <= MAX_ELECTION_PAGES; page++) {
		searchParams.set('page', String(page));
		searchParams.set('pageSize', String(ELECTION_PAGE_SIZE));
		const data = await fetchJson<T[]>(`${GP_API_ELECTIONS_BASE_URL}/${path}?${searchParams}`, options);
		if (!Array.isArray(data)) return page === 1 ? null : rows;
		rows.push(...data);
		if (data.length < ELECTION_PAGE_SIZE) return rows;
	}
	return rows;
}

export async function getRacesByYear(params: {
	zipcode: string;
	level?: 'LOCAL' | 'CITY' | 'COUNTY' | 'STATE' | 'FEDERAL';
	electionDate?: string;
}): Promise<RaceNode[]> {
	const searchParams = new URLSearchParams({ zipcode: params.zipcode });
	if (params.level) searchParams.set('level', params.level);
	if (params.electionDate) searchParams.set('electionDate', params.electionDate);
	const url = `${GP_API_ELECTIONS_BASE_URL}/races-by-year?${searchParams}`;
	const data = await fetchJson<RaceNode[]>(url);
	return data ?? [];
}

export async function getDistrictTypes(params: {
	state: string;
	electionYear: number;
	excludeInvalid?: boolean;
}): Promise<DistrictTypeItem[]> {
	const searchParams = new URLSearchParams({
		state: params.state.toUpperCase(),
		electionYear: params.electionYear.toString(),
		excludeInvalid: (params.excludeInvalid ?? true).toString(),
	});
	const url = `${GP_API_ELECTIONS_BASE_URL}/districts/types?${searchParams}`;
	const data = await fetchJson<DistrictTypeItem[]>(url, CACHE_OPTIONS);
	return data ?? [];
}

export async function getDistrictNames(params: {
	L2DistrictType: string;
	state: string;
	electionYear: number;
	excludeInvalid?: boolean;
}): Promise<DistrictNameItem[]> {
	const searchParams = new URLSearchParams({
		L2DistrictType: params.L2DistrictType,
		state: params.state.toUpperCase(),
		electionYear: params.electionYear.toString(),
	});
	// election-api defaults this to false and gp-api to true; every caller here
	// was written against false, so send it to both.
	searchParams.set('excludeInvalid', (params.excludeInvalid ?? false).toString());
	const url = `${GP_API_ELECTIONS_BASE_URL}/districts/names?${searchParams}`;
	const data = await fetchJson<DistrictNameItem[]>(url, CACHE_OPTIONS);
	return data ?? [];
}

export async function getPositionById(id: string): Promise<PositionDetail | null> {
	const url = `${GP_API_ELECTIONS_BASE_URL}/positions/${encodeURIComponent(id)}`;
	return fetchJson<PositionDetail>(url, CACHE_OPTIONS);
}

async function fetchRaceBySlug(
	raceSlug: string,
	includePlace: boolean,
	isPrimary?: boolean,
	electionDateStart?: string,
	electionDateEnd?: string,
): Promise<RaceDetail | null> {
	const result = await fetchRaceBySlugOutcome(raceSlug, includePlace, isPrimary, electionDateStart, electionDateEnd);
	return result === READ_FAILED ? null : result;
}

/** A race read that could not be answered (shed, 5xx after retries, transport error, other 4xx). */
const READ_FAILED = Symbol('read failed');

/** As fetchRaceBySlug, but a failed read is READ_FAILED rather than null, which means no race. */
async function fetchRaceBySlugOutcome(
	raceSlug: string,
	includePlace: boolean,
	isPrimary?: boolean,
	electionDateStart?: string,
	electionDateEnd?: string,
): Promise<RaceDetail | null | typeof READ_FAILED> {
	const searchParams = new URLSearchParams({
		raceSlug,
		includePlace: includePlace.toString(),
	});
	if (isPrimary !== undefined) {
		searchParams.set('isPrimary', isPrimary.toString());
	}
	if (electionDateStart) {
		searchParams.set('electionDateStart', electionDateStart);
	}
	if (electionDateEnd) {
		searchParams.set('electionDateEnd', electionDateEnd);
	}
	const url = `${GP_API_ELECTIONS_BASE_URL}/races?${searchParams}`;
	const outcome = await fetchJsonOutcome<RaceDetail[]>(url, CACHE_OPTIONS);
	if (outcome.kind === 'failed') return READ_FAILED;
	if (outcome.kind === 'missing') return null;
	const data = outcome.data;
	return Array.isArray(data) && data.length > 0 ? (data[0] ?? null) : null;
}

/**
 * A race by its slug, general election first and the primary only if there is no general.
 *
 * `/v1/races` coerces an absent `isPrimary` to `false` rather than leaving it unset, so the
 * unfiltered call is really a general-elections-only call. Offices whose feed carries a primary
 * row and no general one (MN's county auditor and recorder seats, NY's county court judge) came
 * back empty, and every position page for them 404'd while the county index page and the
 * "View Position" link on each officeholder's /people profile went on listing them (25 of the
 * 26 dead position-page URLs under /elections in the 2026-09-18 crawl).
 *
 * The retry costs a second request only on the path that would otherwise render a 404, so a
 * page that resolves today still makes exactly one call. An explicit `isPrimary` is the
 * caller's own filter and is never second-guessed.
 */
export async function getRaceBySlug(
	raceSlug: string,
	includePlace = true,
	filters?: { isPrimary?: boolean },
): Promise<RaceDetail | null> {
	// A slug can name many race rows: every California Assembly district shares
	// `ca/state-representative`, across every election year, and the API folds
	// them into one answer picked by id, which on that page was a 2022 race while
	// the candidates linking to it were running in 2026. Ask for an upcoming race
	// first (election day itself still counts), and only then fall back to the
	// unfiltered read, so an office with no upcoming election still resolves to
	// its last race the way it always did. The explicit-filter path is left as
	// it was: those callers ask for a specific row on purpose.
	if (filters?.isPrimary !== undefined) {
		return fetchRaceBySlug(raceSlug, includePlace, filters.isPrimary);
	}
	const since = upcomingSinceDateOnly();
	const upcoming = await fetchRaceBySlug(raceSlug, includePlace, undefined, since);
	if (upcoming) return upcoming;
	// With nothing ahead, the unfiltered read is not "the last race": the API keeps
	// the lowest-id row per slug, usually the oldest cycle, so after Nov 3, 2026
	// the AL, CA, GA and TX governor pages all read "Last election November 8,
	// 2022" (Emily, 2026-11-12). Narrow to recent windows first; within one, a
	// two-year office still sees only its last cycle.
	//
	// The unfiltered read goes first and alone because every window is the same
	// query narrowed by date: when it finds nothing, none of them can. Slugs with
	// no race at all are most of what the crawl asks for (35,744 of 37,058 /races
	// errors in the hour of ENG-11943), and each one used to cost six reads against
	// gp-api's machine read cap. Now it costs three. A past-only race pays one more
	// round trip than before and the same five reads.
	//
	// Only a read that answered "no race" may skip the windows. A read that failed
	// (shed, timeout, 5xx) says nothing about the race, and treating it as empty
	// would 404 a real past race, or show its primary, for as long as the page is
	// cached. So a failed unfiltered read still asks the windows, as before.
	const unfiltered = await fetchRaceBySlugOutcome(raceSlug, includePlace);
	if (unfiltered === null) return fetchRaceBySlug(raceSlug, includePlace, true);
	const windowed = await Promise.all(
		RECENT_PAST_WINDOWS_YEARS.map(async years => {
			return await fetchRaceBySlug(raceSlug, includePlace, undefined, dateOnlyYearsBefore(since, years), since);
		}),
	);
	const found = windowed.find(r => r !== null);
	if (found) return found;
	if (unfiltered !== READ_FAILED) return unfiltered;
	return fetchRaceBySlug(raceSlug, includePlace, true);
}

const RECENT_PAST_WINDOWS_YEARS = [1, 2, 4];

function dateOnlyYearsBefore(dateOnly: string, years: number): string {
	const d = new Date(`${dateOnly}T00:00:00Z`);
	d.setUTCFullYear(d.getUTCFullYear() - years);
	return d.toISOString().slice(0, 10);
}

/**
 * The lower bound for "upcoming". Yesterday in UTC, not today: a US election
 * day is still in progress after midnight UTC (4pm Pacific), and a "from today"
 * filter would drop it for the rest of the evening. Reaching one day back keeps
 * the day's race upcoming everywhere in the country; the cost is that a race
 * counts as upcoming for up to a day after it closes, which the decided state
 * (read from winners, not from this) is unaffected by.
 */
function upcomingSinceDateOnly(): string {
	const d = new Date();
	d.setUTCDate(d.getUTCDate() - 1);
	return d.toISOString().slice(0, 10);
}

/** Resolves joint city office races; API slugs omit the county segment. */
export async function getSubplaceRaceBySlug(params: {
	state: string;
	county: string;
	city: string;
	subplace: string;
	positionSlug: string;
}): Promise<RaceDetail | null> {
	const { state, county, city, subplace, positionSlug } = params;
	let race = await getRaceBySlug(buildSubplaceRaceSlug(state, city, subplace, positionSlug, county));
	if (!race) {
		race = await getRaceBySlug(buildSubplaceRaceSlug(state, city, subplace, positionSlug));
	}
	return race;
}

/**
 * Candidacies by race, position or race slug, each carrying its own `Race` row.
 *
 * The race is asked for on purpose: a race slug can name many rows (every
 * Michigan Senate district is `mi/state-senator`), and a candidate's seat lives
 * on their own row's `subAreaName` / `subAreaValue`. Reading the seat off the
 * slug's race instead tagged every card on a profile with the one district the
 * API happened to return first (Emily, 2026-10-06).
 */
export async function getCandidacies(params: {
	raceId?: string;
	positionId?: string;
	raceSlug?: string;
}): Promise<CandidacyItem[]> {
	return (await getCandidaciesOrNull(params)) ?? [];
}

/**
 * `null` when election-api gave no usable answer (transport failure, 5xx after
 * retries, or 404), as opposed to a race that genuinely has no candidacies.
 * Callers that publish a count need the distinction; `getCandidacies` folds it.
 */
export async function getCandidaciesOrNull(params: {
	raceId?: string;
	positionId?: string;
	raceSlug?: string;
}): Promise<CandidacyItem[] | null> {
	const searchParams = new URLSearchParams();
	if (params.raceId) searchParams.set('raceId', params.raceId);
	if (params.positionId) searchParams.set('positionId', params.positionId);
	if (params.raceSlug) searchParams.set('raceSlug', params.raceSlug);
	if (searchParams.toString() === '') return null;
	// Each candidacy's own Race row, which carries its seat (subAreaName /
	// subAreaValue). A shared race slug names every district's race, so the
	// slug's race is the wrong place to read a seat from (Emily, 2026-10-06).
	searchParams.set('includeRace', 'true');
	// A shared race slug names every district's race across every cycle, which
	// can run past gp-api's page.
	return fetchElectionList<CandidacyItem>('candidacies', searchParams);
}

export async function getCandidateBySlug(params: {
	slug: string;
	includeStances?: boolean;
	includeRace?: boolean;
}): Promise<CandidacyItem | null> {
	const searchParams = new URLSearchParams({
		slug: params.slug,
		includeStances: (params.includeStances ?? true).toString(),
		includeRace: (params.includeRace ?? true).toString(),
	});
	const url = `${GP_API_ELECTIONS_BASE_URL}/candidacies?${searchParams}`;
	const data = await fetchJson<CandidacyItem[]>(url, CACHE_OPTIONS);
	return Array.isArray(data) && data.length > 0 ? (data[0] ?? null) : null;
}

/**
 * Candidacy slug strings for a state (same source as sitemap candidate URLs).
 */
export async function fetchCandidacySlugs(stateCode: string): Promise<string[]> {
	const searchParams = new URLSearchParams({
		state: stateCode.toUpperCase(),
		columns: 'slug',
	});
	const data = await fetchElectionList<{ slug?: string }>('candidacies', searchParams, CACHE_OPTIONS);
	if (!data) return [];
	return data.map(c => c.slug).filter((s): s is string => typeof s === 'string' && s.length > 0);
}

export async function findCampaignByRace(params: {
	raceId: string;
	firstName: string;
	lastName: string;
}): Promise<FindByRaceIdResponse | null> {
	const firstName = normalizeCandidateLookupName(params.firstName);
	const lastName = normalizeCandidateLookupName(params.lastName);
	if (!firstName || !lastName) {
		return null;
	}

	const searchParams = new URLSearchParams({
		raceId: params.raceId,
		firstName,
		lastName,
	});
	const url = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/public-campaigns?${searchParams}`;
	return fetchJson<FindByRaceIdResponse>(url, { headers: await gpApiAuthHeaders() });
}

/**
 * Cache tag for everything that composes one person's public page. gp-api busts
 * this tag (via /api/revalidate-person) on publish/unpublish/delete/edit so the
 * page is regenerated regardless of its name-based slug.
 */
export function personCacheTag(personId: string): string {
	return `person:${personId.toLowerCase()}`;
}

function personCacheOptions(personId: string): RequestInit {
	return { next: { revalidate: 3600, tags: [personCacheTag(personId)] } };
}

/**
 * Cache tag for the set of people whose pages must never be advertised. Busted
 * by /api/revalidate-person when gp-api says the person moved into or out of
 * that set, so a fresh takedown reaches the *other* profiles that carry the
 * removed person's photo on a card, not just their own page. Every profile
 * and position page reads the set, so an edit that leaves it alone must not
 * bust it.
 */
export const PEOPLE_REMOVALS_CACHE_TAG = 'people-removals';

/**
 * Cache tag for the set of people with a live profile, which decides whose
 * own photo a card shows. Busted by /api/revalidate-person on publish,
 * unpublish and delete, the writes that change the set.
 */
export const PEOPLE_PUBLISHED_CACHE_TAG = 'people-published';

/**
 * Person ids gp-api has flagged as removed (a privacy takedown, or an owner who
 * deleted their profile — gp-api collapses both because the consequence is the
 * same: never advertise this page).
 *
 * Returns null, not an empty set, when the feed cannot be read. Callers treat
 * null as "assume everyone is removed" and drop every card photo: a gp-api blip
 * should cost us some thumbnails, never republish a photo somebody asked us to
 * take down.
 */
export async function getRemovedPersonIds(): Promise<Set<string> | null> {
	const url = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/public-person-profiles/unlisted`;
	try {
		const rows = (await fetchGpApiJsonCached(url, { revalidate: 3600, tags: [PEOPLE_REMOVALS_CACHE_TAG] })) as Array<{ personId?: string }>;
		if (!Array.isArray(rows)) return null;
		const ids = new Set<string>();
		for (const row of rows) {
			if (row.personId) ids.add(row.personId.toLowerCase());
		}
		return ids;
	} catch (err) {
		if (err instanceof ElectionApiError) {
			console.error(`[electionsApi] ${err.status} ${url}`);
			return null;
		}
		console.error('[electionsApi] removed-person feed unreachable', err);
		return null;
	}
}

/**
 * The read-only civics spine for one person (election-api). Includes their
 * office terms and candidacies. Returns null when no Person row exists yet
 * (e.g. a brand-new user the data team hasn't reconciled).
 */
export async function getPersonByPersonId(personId: string): Promise<PersonItem | null> {
	const url = `${GP_API_ELECTIONS_BASE_URL}/persons/${encodeURIComponent(personId)}`;
	return fetchJson<PersonItem>(url, personCacheOptions(personId));
}

/**
 * Resolves a `/people/<base>-<id8>` URL to a person. election-api parses the
 * trailing 8-hex id suffix and resolves via an indexed id-range scan (the base
 * slug is non-unique). Returns null on miss (404) so the page can 404. The
 * profile then loads by the resolved personId (so per-person cache-busting by
 * `person:<uuid>` tag still applies).
 */
export async function getPersonBySlug(slug: string): Promise<PersonItem | null> {
	const url = `${GP_API_ELECTIONS_BASE_URL}/persons/by-slug/${encodeURIComponent(slug)}`;
	return fetchJson<PersonItem>(url, CACHE_OPTIONS);
}

/**
 * The person a purged duplicate forwards to, or null if this id was never
 * retired. The data team purges duplicate Person rows on an ongoing basis;
 * election-api keeps the forwarding address in PersonMerge and resolves it to
 * the *terminal* survivor, so a survivor later purged itself still answers.
 *
 * Only `/people/<name>-<full-uuid>` (legacy) URLs need this: the current
 * `<base>-<id8>` form is resolved by election-api's by-slug route, which
 * consults PersonMerge itself. See PERSON_ID_RETIREMENT_HANDOFF.md.
 *
 * Tagged with the *retired* id so gp-api busting `person:<retiredId>` on the
 * merge event reaches this lookup too.
 */
export async function getPersonMergeSurvivorId(retiredId: string): Promise<string | null> {
	const url = `${GP_API_ELECTIONS_BASE_URL}/person-merges/${encodeURIComponent(retiredId)}`;
	const merge = await fetchJson<{ survivingId?: string }>(url, personCacheOptions(retiredId));
	return merge?.survivingId ?? null;
}

const MAX_PERSON_MERGE_HOPS = 3;

/**
 * Successive survivors for a purged id, nearest first, so a caller can try each
 * until one actually loads. Empty when the id was never retired.
 *
 * Usually one id: election-api resolves to the *terminal* survivor, so the hop
 * after it 404s and ends the walk. The extra hops exist because our answer is
 * cached under the id we asked about — when that survivor is itself purged
 * later, gp-api busts the survivor's tag, not this one, so the cached hop can
 * point at someone already gone. Re-asking about that survivor reads a tag that
 * *was* busted, which is what gets us to the real terminal survivor rather than
 * 404-ing until the hour elapses.
 */
export async function getPersonMergeSurvivorChain(retiredId: string): Promise<string[]> {
	const chain: string[] = [];
	// Seeded with the id we were asked about: the caller has already tried that
	// one, and a cycle pointing back at it must not put it in the chain again.
	const seen = new Set([retiredId]);
	let currentId = retiredId;

	for (let hop = 0; hop < MAX_PERSON_MERGE_HOPS; hop++) {
		const survivingId = await getPersonMergeSurvivorId(currentId);
		// Not retired: for the first hop that means "never purged"; later it means
		// we have reached the end of the chain.
		if (!survivingId) break;
		// A row pointing at itself, or back into the chain, is a data error the
		// walk must not spin on.
		if (seen.has(survivingId)) break;
		seen.add(survivingId);
		chain.push(survivingId);
		currentId = survivingId;
	}

	return chain;
}

/** Office terms held by a person (election-api). */
export async function getOfficeHoldersByPerson(personId: string): Promise<PersonOfficeHolder[]> {
	const searchParams = new URLSearchParams({ personId, includePosition: 'true' });
	return (await fetchElectionList<PersonOfficeHolder>('officeholders', searchParams, personCacheOptions(personId))) ?? [];
}

/**
 * Office holders sharing a BallotReady geo id — the "Nearby Officials" feed.
 * Person PII is never joined here (election-api omits it), so callers resolve
 * names/slugs separately via getPersonsByIds.
 */
export async function getOfficeHoldersByGeoId(geoId: string): Promise<PersonOfficeHolder[]> {
	const searchParams = new URLSearchParams({ geoId, isCurrent: 'true', includePosition: 'true' });
	return (await fetchElectionList<PersonOfficeHolder>('officeholders', searchParams, CACHE_OPTIONS)) ?? [];
}

/**
 * Office holders for one BallotReady position id: the "Who's currently in
 * office" rows on a position page. Returns null, not [], when election-api gave
 * no answer, so the caller can hide the section rather than publish an empty
 * one. Callers must still filter on `positionId` themselves: if the API were to
 * ignore the parameter the unfiltered feed would list every officeholder.
 */
export async function getOfficeHoldersByPositionIdOrNull(positionId: string): Promise<PersonOfficeHolder[] | null> {
	const searchParams = new URLSearchParams({ positionId, includePosition: 'true' });
	return fetchElectionList<PersonOfficeHolder>('officeholders', searchParams, CACHE_OPTIONS);
}

/** Ids per `/v1/persons?ids=` request. 500 made an 18.5 KB URL that election-api answers with 414. */
export const PERSONS_BY_IDS_BATCH = 200;
/** Ids resolved per call in all; the caller orders the list so the people it is about come first. */
export const PERSONS_BY_IDS_MAX = 1000;

/**
 * Batch-resolves canonical Person rows by id. election-api accepts up to 500
 * ids per request, but 500 UUIDs make a URL past its header limit and the
 * whole request fails with 414 (every location page lost its featured people
 * for an hour, 2026-10-07), so the ids go in requests of 200. `OfficeHolders`
 * and `Candidacies` ride along only when asked for: the list endpoint leaves
 * relations out by default, so a caller that reads a person's current term or
 * their runs off the row must say so.
 */
export async function getPersonsByIds(
	ids: string[],
	options: { includeOfficeHolders?: boolean; includeCandidacies?: boolean } = {},
): Promise<PersonItem[]> {
	const unique = Array.from(new Set(ids.filter(Boolean))).slice(0, PERSONS_BY_IDS_MAX);
	if (unique.length === 0) return [];
	const batches: string[][] = [];
	for (let i = 0; i < unique.length; i += PERSONS_BY_IDS_BATCH) batches.push(unique.slice(i, i + PERSONS_BY_IDS_BATCH));
	const results = await Promise.all(
		batches.map(async batch => {
			const searchParams = new URLSearchParams({ ids: batch.join(',') });
			if (options.includeOfficeHolders) searchParams.set('includeOfficeHolders', 'true');
			if (options.includeCandidacies) searchParams.set('includeCandidacies', 'true');
			const url = `${GP_API_ELECTIONS_BASE_URL}/persons?${searchParams}`;
			const data = await fetchJson<PersonItem[]>(url, CACHE_OPTIONS);
			return Array.isArray(data) ? data : [];
		}),
	);
	return results.flat();
}

/**
 * Precomputed voter-density surface for the person's district (gp-api). This is
 * a progressive enhancement — SSR/SEO content never depends on it, and any
 * non-live result (404 when the person maps to no district, or a transient
 * failure) resolves to null so the profile simply renders no map. The endpoint
 * lives on the heatmap track and may not exist in every environment yet; the
 * null-on-miss contract keeps the profile fully functional regardless. gp-api
 * requires a service token here; a 401/403 is logged as an auth failure and also
 * resolves to null.
 */
export async function getVoterDensityForDistrict(personId: string): Promise<VoterDensity | null> {
	const searchParams = new URLSearchParams({ personId });
	const url = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/public-person-profiles/voter-density?${searchParams}`;
	for (let attempt = 0; attempt <= FETCH_JSON_MAX_RETRIES; attempt++) {
		try {
			return (await fetchGpApiJsonCached(url, { revalidate: 3600, tags: [personCacheTag(personId), ELECTION_DATA_CACHE_TAG] })) as VoterDensity;
		} catch (err) {
			if (!(err instanceof ElectionApiError)) {
				console.error(`[electionsApi] attempt ${attempt + 1}`, err);
			} else if (err.status === 404) {
				return null;
			} else if (err.status === 401 || err.status === 403) {
				console.error(`[electionsApi] gp-api auth failure ${err.status} ${url}; our token (GP_API_SERVICE_TOKEN or Vercel OIDC) is missing, expired, or rejected.`);
				return null;
			} else if (err.status < 500 || err.shed) {
				console.error(`[electionsApi] ${err.status} ${url}`);
				return null;
			} else {
				console.error(`[electionsApi] ${err.status} ${url} (attempt ${attempt + 1})`);
			}
		}
		if (attempt < FETCH_JSON_MAX_RETRIES) {
			await sleep(retryDelayMs(attempt));
		}
	}
	return null;
}

/**
 * Result of resolving a person's product overlay (gp-api). The distinction
 * matters for the render gate:
 *  - `live`        → an owner has claimed + published a profile; enrich the page.
 *  - `absent`      → nobody has claimed this person; the page still renders as an
 *                    unclaimed, programmatic-SEO profile from the election-api
 *                    spine, with claim CTAs.
 *  - `unpublished` → someone owns a profile here but it is not live. Renders the
 *                    same spine page as `absent`, minus every claim CTA — they
 *                    already claimed it, so asking them to claim it is wrong, and
 *                    asking voters to nudge them to finish it is worse.
 *  - `gone`        → the owner deleted their profile; suppress the page entirely.
 */
export type PublicPersonProfileResult =
	| { status: 'live'; profile: PublicPersonProfile }
	| { status: 'absent' }
	| { status: 'unpublished' }
	| { status: 'gone' }
	| { status: 'removed' };

/**
 * The product-owned overlay for a person's public profile (gp-api). gp-api
 * returns 200 (live, removed, or unpublished), 404 (never created), or 410
 * (deleted). We map those to the render-gate outcomes above; any transient/5xx
 * failure falls back to `absent` so the spine page still renders instead of
 * 404-ing.
 *
 * A 401 or 403 is the exception: it means our service token is missing, expired, or
 * rejected, so we cannot know whether this person asked to be taken down. That
 * maps to `removed` (noindex, no photo, no claim CTAs) rather than `absent`,
 * which would republish a takedown as an indexable unclaimed page.
 */
export async function getPublicPersonProfileStatus(personId: string): Promise<PublicPersonProfileResult> {
	const searchParams = new URLSearchParams({ personId });
	const url = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/public-person-profiles?${searchParams}`;
	for (let attempt = 0; attempt <= FETCH_JSON_MAX_RETRIES; attempt++) {
		try {
			const profile = (await fetchGpApiJsonCached(url, { revalidate: 3600, tags: [personCacheTag(personId)] })) as PublicPersonProfile;
			// Privacy takedown: gp-api answers 200 with { removed: true } and no
			// authored content. Render the minimal "removal requested" states.
			if (profile.removed === true) return { status: 'removed' };
			// Checked after `removed` because a takedown outranks the owner's own
			// publish state, and gp-api only ever sends one of the two markers.
			if (profile.unpublished === true) return { status: 'unpublished' };
			return { status: 'live', profile };
		} catch (err) {
			if (!(err instanceof ElectionApiError)) {
				console.error(`[electionsApi] overlay attempt ${attempt + 1}`, err);
			} else if (err.status === 410) {
				return { status: 'gone' };
			} else if (err.status === 404) {
				return { status: 'absent' };
			} else if (err.status === 401 || err.status === 403) {
				console.error(
					`[electionsApi] gp-api auth failure ${err.status} ${url}; our token (GP_API_SERVICE_TOKEN or Vercel OIDC) is missing, expired, or rejected. Rendering the page as removed (noindex) until auth is fixed.`,
				);
				return { status: 'removed' };
			} else if (err.status < 500 || err.shed) {
				console.error(`[electionsApi] ${err.status} ${url}`);
				return { status: 'absent' };
			} else {
				console.error(`[electionsApi] ${err.status} ${url} (attempt ${attempt + 1})`);
			}
		}
		if (attempt < FETCH_JSON_MAX_RETRIES) {
			await sleep(retryDelayMs(attempt));
		}
	}
	return { status: 'absent' };
}

/**
 * Person ids with a live GoodParty.org profile (gp-api `/published`; a few
 * dozen rows). Null when the feed cannot be read, so a caller can tell "nobody"
 * from "unknown". A publish reaches the cards through PEOPLE_PUBLISHED_CACHE_TAG.
 */
export async function getPublishedPersonProfileIds(): Promise<Set<string> | null> {
	const url = `${GP_API_BASE_URL.replace(/\/$/, '')}/v1/public-person-profiles/published`;
	try {
		const rows = (await fetchGpApiJsonCached(url, { revalidate: 3600, tags: [PEOPLE_PUBLISHED_CACHE_TAG] })) as Array<{ personId?: string }>;
		if (!Array.isArray(rows)) return null;
		return new Set(rows.flatMap(row => (row.personId ? [row.personId.toLowerCase()] : [])));
	} catch (err) {
		if (err instanceof ElectionApiError) {
			console.error(`[electionsApi] ${err.status} ${url}`);
			return null;
		}
		console.error(`[electionsApi] ${url}`, err);
		return null;
	}
}

export async function getMostElections(count = 3): Promise<FeaturedCity[]> {
	const url = `${GP_API_ELECTIONS_BASE_URL}/places/most-elections?count=${count}`;
	const data = await fetchJson<FeaturedCity[]>(url, CACHE_OPTIONS);
	return Array.isArray(data) ? data : [];
}

export async function getPlacesByState(params: {
	state: string;
	mtfcc?: string;
	includeRaces?: boolean;
	placeColumns?: string;
	raceColumns?: string;
}): Promise<PlaceItem[]> {
	const searchParams = new URLSearchParams({
		state: params.state.toUpperCase(),
	});
	if (params.mtfcc) searchParams.set('mtfcc', params.mtfcc);
	if (params.includeRaces) searchParams.set('includeRaces', 'true');
	if (params.placeColumns) searchParams.set('placeColumns', params.placeColumns);
	if (params.raceColumns) searchParams.set('raceColumns', params.raceColumns);
	return (await fetchElectionList<PlaceItem>('places', searchParams, CACHE_OPTIONS)) ?? [];
}

/** Normalize place name for comparison (strip punctuation, lowercase). */
export function normalizeName(name: string): string {
	return name.replace(/[.\s''\-]/g, '').toLowerCase();
}

/** Derives county name from county slug (e.g. "ca/los-angeles-county" -> "Los Angeles"). */
function countyNameFromSlug(countySlug: string): string {
	const part = countySlug.split('/').pop() ?? '';
	const withoutSuffix = part.replace(/-(county|parish|city-and-borough|city-and-county|borough|census-area)$/i, '');
	return withoutSuffix.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

export async function getCityPlacesByCounty(params: { state: string; countySlug: string }): Promise<PlaceItem[]> {
	const [allCities, allTowns] = await Promise.all([
		getPlacesByState({ state: params.state, mtfcc: CITY_MTFCC }),
		getPlacesByState({ state: params.state, mtfcc: TOWN_MTFCC }),
	]);
	const countyName = countyNameFromSlug(params.countySlug);
	const normalizedCountyBaseName = canonicalizeCountyEquivalentName(params.state, countyName).baseName;
	return [...allCities, ...allTowns].filter(
		p =>
			knownCountySlugForCity(p.slug) === params.countySlug.toLowerCase() ||
			normalizeName(canonicalizeCountyEquivalentName(params.state, p.countyName ?? '').baseName) ===
				normalizeName(normalizedCountyBaseName),
	);
}

function dedupePlacesBySlug(places: PlaceItem[]): PlaceItem[] {
	const seen = new Set<string>();
	const out: PlaceItem[] = [];
	for (const p of places) {
		const slug = p.slug?.toLowerCase();
		if (!slug || seen.has(slug)) continue;
		seen.add(slug);
		out.push({
			...p,
			name: (p.name ?? '').trim(),
		});
	}
	return out;
}

type CityTwinCandidate = { slug?: string; name?: string; mtfcc?: string; countyName?: string };

/**
 * Pairs each Census filler twin with the city it duplicates.
 *
 * The Census describes a city twice: the incorporated place ("Beatrice", G4110) and a
 * county subdivision covering the same ground ("Beatrice city", G4040). Every "X city"
 * county subdivision checked (NE, MN, ND, NY, WI, KS, MA, NJ; TIGERweb layer 22, Nov
 * 2026) has FUNCSTAT F, a filler unit with no government of its own. election-api
 * loads both as places and hangs a few of the city's offices on the twin, so the city
 * showed up twice (`ne/gage-county/beatrice` and `ne/gage-county/beatrice-city`), each
 * with part of its offices.
 *
 * The twin's slug carries its county (`ne/gage-county/beatrice-city`) and the city's does
 * not (`ne/beatrice`), and MA and MI capitalize the descriptor ("Palmer Town City"). A
 * pair needs a G4040 twin, the same state and county, a last slug segment that is the
 * city's plus `-city`, and a name that is the city's plus " city". A real town or
 * township ("Ithaca town", "Lansing charter township") never matches, and neither does a
 * city named "... City" with no plain city beside it (Jersey City).
 */
export function pairCensusCityTwins<T extends CityTwinCandidate>(places: T[]): { twin: T; city: T }[] {
	const key = (p: T, segment: string) =>
		`${p.slug?.split('/')[0]?.toLowerCase()}|${normalizeName((p.countyName ?? '').replace(/\s+county$/i, ''))}|${segment}`;
	const cities = new Map<string, T>();
	for (const p of places) {
		const segment = p.slug?.split('/').pop()?.toLowerCase();
		if (p.mtfcc === CITY_MTFCC && segment) cities.set(key(p, segment), p);
	}
	const pairs: { twin: T; city: T }[] = [];
	for (const twin of places) {
		const segment = twin.slug?.split('/').pop()?.toLowerCase();
		if (twin.mtfcc !== TOWN_MTFCC || !segment?.endsWith('-city')) continue;
		const city = cities.get(key(twin, segment.slice(0, -'-city'.length)));
		const baseName = /^(.+)\s+city$/i.exec(twin.name?.trim() ?? '')?.[1];
		if (!city || !baseName || baseName !== city.name?.trim()) continue;
		pairs.push({ twin, city });
	}
	return pairs;
}

/**
 * True when a twin holds a township's offices. Those belong to a different government
 * that election-api failed to match (Elba Township on the Elba city twin, Town of
 * Brookfield on Brookfield's), so such a twin is left as it is rather than folded into
 * the city.
 */
export function hasTownshipRace(races: { slug?: string; positionLevel?: string }[]): boolean {
	return races.some(
		r => r.positionLevel?.toUpperCase() === 'TOWNSHIP' || (r.slug?.split('/').pop() ?? '').toLowerCase().startsWith('township-'),
	);
}

/**
 * Pairs each Census town that shares its name with a city ("Bridgeport Town",
 * `ct/fairfield-county/bridgeport-town`, beside "Bridgeport", `ct/bridgeport`).
 *
 * In Connecticut a consolidated city and its town are one government, and election-api
 * loads both, so a few cities had a second page under the town. Pairing alone says
 * nothing about which side holds the government, though: Derby's and Naugatuck's town
 * rows hold the mayor and council while the city row holds only the registrar, and
 * Groton is two real governments. So a pair folds only when the town holds nothing but
 * its town clerk; see `holdsOnlyTownClerk`. Only a city in `CITY_COUNTY_SLUGS` pairs, with
 * the town of its name in its county, so a New York or Wisconsin town beside a city of
 * the same name, a government of its own, is never read or folded.
 */
export function pairCensusTownTwins<T extends CityTwinCandidate>(places: T[]): { twin: T; city: T }[] {
	const cities = new Map<string, T>();
	for (const p of places) {
		const countySlug = knownCountySlugForCity(p.slug);
		const segment = p.slug?.split('/').pop()?.toLowerCase();
		if (p.mtfcc === CITY_MTFCC && countySlug && segment) cities.set(`${countySlug}/${segment}`, p);
	}
	const pairs: { twin: T; city: T }[] = [];
	for (const twin of places) {
		const slug = twin.slug?.toLowerCase();
		if (twin.mtfcc !== TOWN_MTFCC || !slug?.endsWith('-town')) continue;
		const city = cities.get(slug.slice(0, -'-town'.length));
		const baseName = /^(.+)\s+town$/i.exec(twin.name?.trim() ?? '')?.[1];
		if (!city || !baseName || baseName !== city.name?.trim()) continue;
		pairs.push({ twin, city });
	}
	return pairs;
}

/**
 * True when every race on a town twin is its town clerk
 * (`town-clerk-as-separate-from-city-clerk-ct-only`), the one office a consolidated
 * Connecticut town keeps apart from its city. Bridgeport's and Waterbury's town rows
 * hold exactly that (Nov 2026).
 */
export function holdsOnlyTownClerk(races: { slug?: string }[]): boolean {
	return races.length > 0 && races.every(r => (r.slug?.split('/').pop() ?? '').toLowerCase().startsWith('town-clerk'));
}

/**
 * The twins among one county's places that fold into their city, each with that city.
 * Reads each candidate twin's races, which only the ~170 counties with a twin pay for. A
 * twin whose read fails is left unmerged, since its races cannot be checked.
 */
export async function getMergedCityTwins(places: PlaceItem[]): Promise<{ twin: PlaceItem; city: PlaceItem; twinData: PlaceWithFacts }[]> {
	const read = async (pair: { twin: PlaceItem; city: PlaceItem }) => ({ ...pair, twinData: await getElectionsPagePlace({ slug: pair.twin.slug }) });
	const [cityTwins, townTwins] = await Promise.all([
		Promise.all(pairCensusCityTwins(places).map(read)),
		Promise.all(pairCensusTownTwins(places).map(read)),
	]);
	return [
		...cityTwins.flatMap(pair => (pair.twinData && !hasTownshipRace(pair.twinData.Races ?? []) ? [{ ...pair, twinData: pair.twinData }] : [])),
		...townTwins.flatMap(pair => (pair.twinData && holdsOnlyTownClerk(pair.twinData.Races ?? []) ? [{ ...pair, twinData: pair.twinData }] : [])),
	];
}

/**
 * True for a numbered election district inside a county that election-api files as a
 * town ("District 1", `ms/alcorn-county/district-1`). The Census county subdivisions in
 * Mississippi (supervisors districts), Tennessee (civil districts), Virginia (magisterial
 * districts) and some Louisiana parishes are named this way and have no government of
 * their own. Their seats (Mississippi county school board members, Tennessee constables)
 * belong on the county page, so the district is never listed or rendered as a town.
 */
export function isCountyElectionDistrictPlace(place: { slug?: string; name?: string }): boolean {
	const segment = place.slug?.split('/').pop()?.toLowerCase() ?? '';
	return /^district-\d+[a-z]?$/.test(segment) && /^district \d+[a-z]?$/i.test(place.name?.trim() ?? '');
}

/**
 * The county's numbered election districts (see `isCountyElectionDistrictPlace`), each
 * with its races, read six at a time through the same cached read as the district's own
 * page. A district whose read fails is left out.
 */
export async function getCountyElectionDistricts(places: PlaceItem[]): Promise<{ district: PlaceItem; districtData: PlaceWithFacts }[]> {
	const districts = places.filter(isCountyElectionDistrictPlace);
	const out: { district: PlaceItem; districtData: PlaceWithFacts }[] = [];
	for (let i = 0; i < districts.length; i += 6) {
		const batch = await Promise.all(
			districts.slice(i, i + 6).map(async district => ({ district, districtData: await getElectionsPagePlace({ slug: district.slug }) })),
		);
		for (const entry of batch) if (entry.districtData) out.push({ district: entry.district, districtData: entry.districtData });
	}
	return out;
}

export async function getCountyChildPlaces(params: { state: string; countySlug: string }): Promise<PlaceItem[]> {
	const county = await getPlaceBySlug({
		slug: params.countySlug,
		includeChildren: true,
		includeRaces: false,
		placeColumns: 'slug,name,mtfcc,countyName',
	});
	const hierarchyChildren = (county?.children ?? []).filter(p => isCityOrTownMtfcc(p.mtfcc) && !isDistrictMtfcc(p.mtfcc));
	const fallbackCities = await getCityPlacesByCounty(params);
	return dedupePlacesBySlug([...hierarchyChildren, ...fallbackCities]);
}

/** Cards in the Featured Cities carousel, per the redesign (fewer when a place has fewer cities). */
export const FEATURED_CITIES_COUNT = 5;

/**
 * The cities of one place, each carrying its own races so they can be ranked by
 * how many elections they have open.
 *
 * A county hands its cities back in one read. A state cannot: cities are its
 * grandchildren, so this sweeps every city and town in the state and counts the
 * races locally. That sweep is the expensive half of the Featured Cities block and
 * should be replaced by an aggregate on election-api keyed by place and year —
 * `/v1/places/most-elections` takes only `count` today and is national, so there is
 * nothing to scope it with. The other redesign blocks want the same aggregate; see
 * docs/election-redesign-components.md.
 */
async function getCityPlacesWithRaces(params: { state: string; countySlug?: string }): Promise<PlaceItem[]> {
	const placeColumns = 'slug,name,mtfcc,countyName';
	let hierarchyChildren: PlaceItem[] = [];

	if (params.countySlug) {
		const county = await getPlaceBySlug({
			slug: params.countySlug,
			includeChildren: true,
			includeChildRaces: true,
			placeColumns,
			raceColumns: FEATURED_CITY_RACE_COLUMNS,
		});
		// A school district has no cities under it, and its slug carries no county name
		// to narrow the sweep by — so stop here rather than sweep the state for nothing.
		if (isDistrictMtfcc(county?.mtfcc)) return [];
		hierarchyChildren = (county?.children ?? []).filter(p => isCityOrTownMtfcc(p.mtfcc) && !isDistrictMtfcc(p.mtfcc));
	}

	const [cities, towns] = await Promise.all([
		getPlacesByState({
			state: params.state,
			mtfcc: CITY_MTFCC,
			includeRaces: true,
			placeColumns,
			raceColumns: FEATURED_CITY_RACE_COLUMNS,
		}),
		getPlacesByState({
			state: params.state,
			mtfcc: TOWN_MTFCC,
			includeRaces: true,
			placeColumns,
			raceColumns: FEATURED_CITY_RACE_COLUMNS,
		}),
	]);
	const swept = [...cities, ...towns];

	if (!params.countySlug) return dedupePlacesBySlug(swept);

	// Both sources, merged, because the place hierarchy is patchy: a county can come
	// back with some of its cities as children and the rest only in the state list,
	// which would otherwise rank an incomplete set. `getCountyChildPlaces` merges for
	// the same reason, and the city list elsewhere on the page comes from it — a
	// carousel built from the children alone can omit a city that list still shows.
	const countyBase = normalizeName(canonicalizeCountyEquivalentName(params.state, countyNameFromSlug(params.countySlug)).baseName);
	const sweptInCounty = swept.filter(
		p =>
			knownCountySlugForCity(p.slug) === params.countySlug?.toLowerCase() ||
			(p.countyName && normalizeName(canonicalizeCountyEquivalentName(params.state, p.countyName).baseName) === countyBase),
	);
	// Deduped on the city segment, not the whole slug: the same city arrives as
	// `tn/franklin` from the state list and `tn/williamson-county/franklin` as a
	// child, and within one county no two cities share a name.
	return dedupeCitiesByName([...hierarchyChildren, ...sweptInCounty]);
}

/**
 * One place per trailing slug segment, preferring whichever copy came back with
 * races — the two reads disagree about slug depth, and a copy with no races would
 * count as no elections and drop the city. Only safe within one county, where no
 * two cities share a name.
 */
function dedupeCitiesByName(places: PlaceItem[]): PlaceItem[] {
	const byName = new Map<string, PlaceItem>();
	for (const p of places) {
		const key = p.slug?.toLowerCase().split('/').pop();
		if (!key) continue;
		const kept = byName.get(key);
		if (kept && (kept.Races?.length ?? 0) >= (p.Races?.length ?? 0)) continue;
		byName.set(key, { ...p, name: (p.name ?? '').trim() });
	}
	return [...byName.values()];
}

/**
 * The cities to feature for one location page, most open elections first.
 *
 * Scope is the page's own place: the cities of a county on a county page, the other
 * cities of the surrounding county on a city page, every city in the state on a
 * state page. Returns fewer than `count` when the place has fewer cities with
 * anything on the ballot, and an empty list when it has none — the block hides
 * itself rather than render an empty shell.
 *
 * A city only becomes a card once its full `/elections/<county>/<city>` path is
 * known. A city page lives four levels deep, so the shorter `/elections/<state>/<city>`
 * is read as a county, and a city the router cannot place that way is bounced back
 * to the state page — a card that returns the reader to the page they are on. When a
 * city's county cannot be resolved (its `countyName` is missing or matches nothing)
 * it is skipped and the next-ranked city takes the slot.
 */
export async function getFeaturedCities(params: {
	stateCode: string;
	/** County slug (`ca/los-angeles-county`) on a county or city page; omit on a state page. */
	countySlug?: string;
	/** Slug of the city the page is about, so a city page never features itself. */
	citySlug?: string;
	count?: number;
}): Promise<FeaturedCityCard[]> {
	const state = params.stateCode.toUpperCase();
	const count = params.count ?? FEATURED_CITIES_COUNT;
	const places = await getCityPlacesWithRaces({ state, countySlug: params.countySlug });
	// Ranked in full rather than to `count`, so a city that turns out to be
	// unlinkable gives its place up to the next one instead of leaving a gap.
	// A numbered county election district ("District 5") is not a city, however many races it holds.
	const cityPlaces = places.filter(p => !isCountyElectionDistrictPlace(p));
	const ranked = rankFeaturedCities(cityPlaces, { count: cityPlaces.length, excludeSlug: params.citySlug });

	const cards: FeaturedCityCard[] = [];
	for (const { place, openElectionsCount } of ranked) {
		if (cards.length === count) break;
		// One cached read of the state's counties, shared by every city after the first.
		const countySlug =
			params.countySlug ?? (place.countyName ? await resolveCountySlugForPlace(state, place.countyName) : undefined);
		const citySegment = place.slug.split('/').pop();
		if (!countySlug || !citySegment) continue;
		cards.push({
			name: displayPlaceName(place.name),
			stateAbbreviation: state,
			openElectionsCount,
			href: `/elections/${countySlug}/${citySegment}`,
			kind: place.mtfcc === TOWN_MTFCC ? 'town' : 'city',
		});
	}
	return cards;
}

export async function getPlaceBySlug(params: {
	slug: string;
	includeChildren?: boolean;
	includeRaces?: boolean;
	/** Returns each child place with its own races. Needs `includeChildren` as well. */
	includeChildRaces?: boolean;
	placeColumns?: string;
	raceColumns?: string;
}): Promise<PlaceWithFacts | null> {
	const searchParams = new URLSearchParams({
		slug: params.slug,
		includeChildren: (params.includeChildren ?? false).toString(),
		includeRaces: (params.includeRaces ?? false).toString(),
	});
	if (params.includeChildRaces) searchParams.set('includeChildRaces', 'true');
	if (params.placeColumns) searchParams.set('placeColumns', params.placeColumns);
	if (params.raceColumns) searchParams.set('raceColumns', params.raceColumns);
	const url = `${GP_API_ELECTIONS_BASE_URL}/places?${searchParams}`;
	const data = await fetchJson<PlaceWithFacts[]>(url, CACHE_OPTIONS);
	return Array.isArray(data) && data.length > 0 ? (data[0] ?? null) : null;
}

/**
 * The columns every /elections page needs from its own place, as one set.
 *
 * They used to be four different sets: the county/city page asked for
 * `slug,name,mtfcc,countyName`, the featured-people block asked for
 * `slug,name,state,geoId`, the nearby-offices block asked for `slug,name`, and
 * `generateMetadata` asked for every column. The 1-hour cache in front of these
 * reads is keyed on the URL, so four shapes of the same row meant four cache
 * entries and up to four reads of election-api per page render. On 2026-10-05 a
 * crawl of these pages hit two of those shapes 1,406 and 1,420 times in three
 * minutes for one California county, and the duplication was a large part of
 * what pushed election-api past its CPU ceiling.
 *
 * A superset read once is cheaper than four narrow reads, so keep this as the
 * only shape and read it through `getElectionsPagePlace`.
 */
export const ELECTIONS_PAGE_PLACE_COLUMNS = 'slug,name,mtfcc,countyName,state,geoId';

/**
 * The one way an /elections page reads its own place. Every caller gets the
 * same URL, so the cache holds one entry per place slug and a page render asks
 * election-api once however many blocks on it need the place.
 */
export async function getElectionsPagePlace(params: { slug: string }): Promise<PlaceWithFacts | null> {
	return getPlaceBySlug({
		slug: params.slug,
		includeChildren: false,
		includeRaces: true,
		placeColumns: ELECTIONS_PAGE_PLACE_COLUMNS,
		raceColumns: PLACE_RACE_COLUMNS,
	});
}

/** Resolves a county place slug from a state code and county name on a city/town place. */
export async function resolveCountySlugForPlace(state: string, countyName: string): Promise<string | undefined> {
	const counties = await getPlacesByState({ state, mtfcc: COUNTY_MTFCC });
	const target = normalizeName(canonicalizeCountyEquivalentName(state, countyName).baseName);
	for (const county of counties) {
		if (!county.slug || !county.name) continue;
		const countyBase = normalizeName(stripCountySuffix(county.name));
		if (countyBase === target) return county.slug;
	}
	return undefined;
}

/**
 * Every city/town slug in one state mapped to its canonical county slug
 * (`nc/greensboro` → `nc/guilford-county`), the lookup
 * `buildElectionPositionHrefFromRaceSlug` needs to expand a county-less race
 * slug into the 4-level `/elections` URL.
 *
 * `resolveCountySlugForPlace` answers the same question one place at a time, but
 * it needs a `countyName` the caller already holds. A caller holding only race
 * slugs — the /people profile, whose links come from the person spine and never
 * carry a place payload — would have to fetch each race just to learn its county,
 * so this builds the whole state's lookup in one pass instead. All three
 * requests are the same cached `/v1/places` responses the elections pages and the
 * profile's own "Explore Elections" band already read, so in practice this costs
 * a cache hit rather than a round trip.
 */
export async function getCitySlugToCountySlugMap(
	state: string,
	options?: { walkCountiesWhenEmpty?: boolean },
): Promise<Map<string, string>> {
	const code = state.toUpperCase();
	const [counties, cities, towns] = await Promise.all([
		getPlacesByState({ state: code, mtfcc: COUNTY_MTFCC }),
		getPlacesByState({ state: code, mtfcc: CITY_MTFCC }),
		getPlacesByState({ state: code, mtfcc: TOWN_MTFCC }),
	]);

	const countySlugByBaseName = new Map<string, string>();
	for (const county of counties) {
		if (!county.slug || !county.name) continue;
		countySlugByBaseName.set(normalizeName(stripCountySuffix(county.name)), county.slug);
	}

	const citySlugToCountySlug = new Map<string, string>();
	for (const place of [...cities, ...towns]) {
		if (!place.slug || !place.countyName) continue;
		const base = canonicalizeCountyEquivalentName(code, place.countyName).baseName;
		const countySlug = countySlugByBaseName.get(normalizeName(base));
		if (countySlug) citySlugToCountySlug.set(place.slug, countySlug);
	}
	if (citySlugToCountySlug.size > 0 || !options?.walkCountiesWhenEmpty) return citySlugToCountySlug;
	const walked = await walkCountiesForCitySlugMap(counties);
	for (const city of cities) {
		const countySlug = knownCountySlugForCity(city.slug);
		if (countySlug) walked.set(city.slug, countySlug);
	}
	return walked;
}

/**
 * The same city → county lookup, read off the counties instead of the state.
 *
 * Connecticut maps nothing from the state-level sweeps: it abolished county government
 * and its county-equivalents became planning regions in 2022. The data is there —
 * `/v1/places?slug=ct/<county>&includeChildren=true` returns the towns, which is why
 * `/elections/ct/fairfield-county` links to 19 of them — only the state-level path is
 * broken. `sitemap-entries.ts` and `resolvePlace.ts` each already work around this the
 * same way; this is the callers-of-the-map version, behind the opt-in flag because
 * walking every county nationwide would be roughly 3,255 extra calls.
 *
 * The county is known exactly for each child (we just walked it), so the mapping is
 * built directly rather than depending on the child's own `countyName` matching.
 */
async function walkCountiesForCitySlugMap(counties: PlaceItem[]): Promise<Map<string, string>> {
	const childLists = await Promise.all(
		counties
			.filter((county): county is PlaceItem & { slug: string } => Boolean(county.slug))
			.map(async county => {
				// Params kept identical to getPlaceBySlug's known-working call, including
				// the explicit includeRaces: false.
				const result = await getPlaceBySlug({
					slug: county.slug,
					includeChildren: true,
					includeRaces: false,
					placeColumns: 'slug,name,mtfcc,countyName',
				});
				const children = (result?.children ?? []).filter(
					(child): child is PlaceItem & { slug: string } => Boolean(child.slug) && isCityOrTownMtfcc(child.mtfcc),
				);
				return children.map(child => [child.slug, county.slug] as const);
			}),
	);
	return new Map(childLists.flat());
}

/** Every county-equivalent slug in one state, for checking that a URL segment names a real county. */
export async function getCountySlugsByState(state: string): Promise<Set<string>> {
	const counties = await getPlacesByState({ state, mtfcc: COUNTY_MTFCC });
	return new Set(counties.map(county => county.slug).filter((slug): slug is string => Boolean(slug)));
}

/** County slug → plain name for the state's independent cities ("va/fairfax-city" → "Fairfax"). */
export async function getIndependentCitiesByState(state: string): Promise<Map<string, string>> {
	const counties = await getPlacesByState({ state, mtfcc: COUNTY_MTFCC });
	return new Map(
		counties.flatMap(county => {
			const base = independentCityBaseName(county.name);
			return county.slug && base ? [[county.slug, base] as const] : [];
		}),
	);
}

/**
 * The county slug for one city slug, asked of that city directly.
 *
 * {@link getCitySlugToCountySlugMap} answers this for a whole state in one pass, but a
 * city the state sweep never returned, or whose `countyName` matches no county row, is
 * simply absent from it — Coeur d'Alene ID, Princes Lakes IN, D'Iberville MS, Reiles
 * Acres ND and Suffolk VA were each missing that way in the 2026-09-18 crawl, leaving
 * their profiles linking county-less URLs. A profile links a handful of races, so asking
 * per place for the few the bulk map missed is affordable where doing it for every race
 * would not be.
 */
export async function resolveCountySlugForCitySlug(citySlug: string): Promise<string | undefined> {
	const state = citySlug.split('/')[0];
	if (!state) return undefined;
	const place = await getPlaceBySlug({ slug: citySlug, placeColumns: 'slug,name,mtfcc,countyName' });
	if (!place?.countyName) return undefined;
	return resolveCountySlugForPlace(state, place.countyName);
}

export type RaceElectionHrefs = {
	positionHref?: string;
};

/**
 * Resolves the canonical elections position path for a race slug. Expands
 * city/town 3-part slugs to 4-level URLs when county can be resolved. (It used
 * to resolve the candidate listing path too; those pages are retired and
 * redirect to the position page, see `candidates-redirects.ts`.)
 */
export async function resolveRaceElectionHrefs(raceSlug: string | undefined, positionLevel?: string): Promise<RaceElectionHrefs> {
	if (!raceSlug) return {};

	const raceEntry = { slug: raceSlug, positionLevel };
	const parts = raceSlug.split('/').filter(Boolean);
	const prefixParts = parts.slice(0, -1);
	const level = (positionLevel ?? '').toUpperCase();
	const mightNeedCountyExpansion = prefixParts.length === 2 && (level === '' || level === 'CITY' || level === 'LOCAL');

	if (!mightNeedCountyExpansion) {
		const positionHref = buildElectionPositionHrefFromRaceSlug(raceEntry);
		return {
			positionHref,
		};
	}

	const fullRace = await getRaceBySlug(raceSlug);
	const effectiveLevel = (positionLevel || fullRace?.positionLevel || '').toUpperCase();
	if (effectiveLevel !== 'CITY' && effectiveLevel !== 'LOCAL') {
		const positionHref = buildElectionPositionHrefFromRaceSlug({
			slug: raceSlug,
			positionLevel: effectiveLevel,
		});
		return {
			positionHref,
		};
	}

	if (!isCityOrTownMtfcc(fullRace?.Place?.mtfcc)) {
		const positionHref = buildElectionPositionHrefFromRaceSlug({
			slug: raceSlug,
			positionLevel: effectiveLevel,
		});
		return {
			positionHref,
		};
	}

	const countyName = fullRace?.Place?.countyName;
	const state = fullRace?.state ?? prefixParts[0]?.toUpperCase();
	if (!countyName || !state) {
		const positionHref = buildElectionPositionHrefFromRaceSlug({
			slug: raceSlug,
			positionLevel: effectiveLevel,
		});
		return {
			positionHref,
		};
	}

	const countySlug = await resolveCountySlugForPlace(state, countyName);
	if (!countySlug) {
		const positionHref = buildElectionPositionHrefFromRaceSlug({
			slug: raceSlug,
			positionLevel: effectiveLevel,
		});
		return {
			positionHref,
		};
	}

	const citySlugToCountySlug = new Map([[prefixParts.join('/'), countySlug]]);
	const expandedRace = { slug: raceSlug, positionLevel: effectiveLevel };
	return {
		positionHref: buildElectionPositionHrefFromRaceSlug(expandedRace, { citySlugToCountySlug }),
	};
}

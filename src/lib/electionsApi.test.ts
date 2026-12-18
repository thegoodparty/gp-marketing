import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { PlaceItem } from '~/types/elections';
import { __resetElectionApiAuthForTests } from './electionApiAuth';
import { lastCacheCall, resetNextCacheMock } from '~/testing/nextCacheMock';
import { blockVercelOidcToken, fakeVercelOidcToken, saveVercelOidcEnv, setVercelRequestOidcToken } from '~/testing/vercelOidc';
import {
	ELECTION_PAGE_SIZE,
	findCampaignByRace,
	getCitySlugToCountySlugMap,
	getCountyChildPlaces,
	getDistrictNames,
	getPlacesByState,
	getFeaturedCities,
	getCountySlugsByState,
	getPersonMergeSurvivorChain,
	getPersonMergeSurvivorId,
	getPersonsByIds,
	getPersonByPersonId,
	getCandidacies,
	getPublicPersonProfileStatus,
	getPublishedPersonProfileIds,
	getRaceBySlug,
	getRemovedPersonIds,
	getVoterDensityForDistrict,
	getCountyElectionDistricts,
	hasTownshipRace,
	holdsOnlyTownClerk,
	isCountyElectionDistrictPlace,
	isStateIndexDistrictPlace,
	knownCountySlugForCity,
	pairCensusCityTwins,
	pairCensusTownTwins,
	resolveCountySlugForCitySlug,
	resolveCountySlugForPlace,
	resolveRaceElectionHrefs,
} from './electionsApi';

type FetchMockResponse = {
	match(url: string): boolean;
	body: unknown;
	status?: number;
};

const originalFetch = globalThis.fetch;
const ORIGINAL_RUNTIME = process.env['NEXT_RUNTIME'];

let restoreVercelOidcEnv: () => void;

function withFetchMock(responses: FetchMockResponse[]) {
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		const match = responses.find(r => r.match(url));
		if (!match) {
			return new Response(JSON.stringify([]), { status: 200 });
		}
		return new Response(JSON.stringify(match.body), {
			status: match.status ?? 200,
			headers: { 'content-type': 'application/json' },
		});
	}) as typeof fetch;
}

function slugs(items: PlaceItem[]): string[] {
	return items.map(i => i.slug);
}

beforeEach(() => {
	// Fail-soft path: no credential, so gp-api reads go out unauthenticated
	// (these tests don't assert on auth headers).
	restoreVercelOidcEnv = saveVercelOidcEnv();
	blockVercelOidcToken();
	// Skip the warn-once log — these tests intentionally exercise the fail-soft path.
	__resetElectionApiAuthForTests({ warnedNoToken: true });
	globalThis.fetch = originalFetch;
	resetNextCacheMock();
});

afterEach(() => {
	if (ORIGINAL_RUNTIME === undefined) {
		delete process.env['NEXT_RUNTIME'];
	} else {
		process.env['NEXT_RUNTIME'] = ORIGINAL_RUNTIME;
	}
	restoreVercelOidcEnv();
	__resetElectionApiAuthForTests();
	globalThis.fetch = originalFetch;
});

describe('getCountyChildPlaces', () => {
	test('returns hierarchy children for NV Mineral County (G4040 town-style child)', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=nv%2Fmineral-county'),
				body: [
					{
						slug: 'nv/mineral-county',
						name: 'Mineral County',
						mtfcc: 'G4020',
						children: [
							{
								slug: 'nv/mineral-county/hawthorne',
								name: 'Hawthorne ',
								mtfcc: 'G4040',
								state: 'NV',
								countyName: 'Mineral',
							},
							{
								slug: 'nv/mineral-county-school-district',
								name: 'Mineral County School District',
								mtfcc: 'G5420',
								state: 'NV',
								countyName: 'Mineral',
							},
						],
					},
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'NV', countySlug: 'nv/mineral-county' });
		expect(slugs(result)).toEqual(['nv/mineral-county/hawthorne']);
		expect(result[0]?.name).toBe('Hawthorne');
	});

	test('merges hierarchy and fallback cities for NV Lyon County and dedupes duplicate slugs', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=nv%2Flyon-county'),
				body: [
					{
						slug: 'nv/lyon-county',
						name: 'Lyon County',
						mtfcc: 'G4020',
						children: [
							{
								slug: 'nv/lyon-county/smith-valley',
								name: 'Smith Valley ',
								mtfcc: 'G4040',
								state: 'NV',
								countyName: 'Lyon',
							},
							{
								slug: 'nv/fernley',
								name: 'Fernley',
								mtfcc: 'G4110',
								state: 'NV',
								countyName: 'Lyon',
							},
						],
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') &&
					url.includes('state=NV') &&
					url.includes('mtfcc=G4110'),
				body: [
					{
						slug: 'nv/fernley',
						name: 'Fernley',
						mtfcc: 'G4110',
						state: 'NV',
						countyName: 'Lyon',
					},
					{
						slug: 'nv/yerington',
						name: 'Yerington',
						mtfcc: 'G4110',
						state: 'NV',
						countyName: 'Lyon',
					},
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'NV', countySlug: 'nv/lyon-county' });
		expect(slugs(result)).toEqual([
			'nv/lyon-county/smith-valley',
			'nv/fernley',
			'nv/yerington',
		]);
	});

	test('returns hierarchy town children for CT Hartford County even with regional countyName values', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=ct%2Fhartford-county'),
				body: [
					{
						slug: 'ct/hartford-county',
						name: 'Hartford County',
						mtfcc: 'G4020',
						children: [
							{
								slug: 'ct/hartford-county/avon-town',
								name: 'Avon Town',
								mtfcc: 'G4040',
								state: 'CT',
								countyName: 'Capitol',
							},
							{
								slug: 'ct/hartford',
								name: 'Hartford',
								mtfcc: 'G4110',
								state: 'CT',
								countyName: 'Capitol',
							},
						],
					},
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'CT', countySlug: 'ct/hartford-county' });
		expect(slugs(result)).toEqual(['ct/hartford-county/avon-town', 'ct/hartford']);
	});

	// As election-api returns them (Nov 2026): the county's children are only its towns,
	// and the cities carry a planning region, so only the known county places them.
	test('lists a Connecticut city that is no county child under its known county', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=ct%2Ffairfield-county'),
				body: [
					{
						slug: 'ct/fairfield-county',
						name: 'Fairfield County',
						mtfcc: 'G4020',
						children: [{ slug: 'ct/fairfield-county/greenwich-town', name: 'Greenwich Town', mtfcc: 'G4040', countyName: 'Western Connecticut' }],
					},
				],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=CT') && url.includes('mtfcc=G4110'),
				body: [
					{ slug: 'ct/stamford', name: 'Stamford', mtfcc: 'G4110', countyName: 'Western Connecticut' },
					{ slug: 'ct/danbury', name: 'Danbury', mtfcc: 'G4110', countyName: 'Western Connecticut' },
					{ slug: 'ct/hartford', name: 'Hartford', mtfcc: 'G4110', countyName: 'Capitol' },
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'CT', countySlug: 'ct/fairfield-county' });
		expect(slugs(result)).toEqual(['ct/fairfield-county/greenwich-town', 'ct/stamford', 'ct/danbury']);
	});

	test('falls back to countyName city matching when hierarchy children are empty', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=wv%2Fbraxton-county'),
				body: [
					{
						slug: 'wv/braxton-county',
						name: 'Braxton County',
						mtfcc: 'G4020',
						children: [],
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') &&
					url.includes('state=WV') &&
					url.includes('mtfcc=G4110'),
				body: [
					{
						slug: 'wv/sutton',
						name: 'Sutton',
						mtfcc: 'G4110',
						state: 'WV',
						countyName: 'Braxton',
					},
					{
						slug: 'wv/gassaway',
						name: 'Gassaway',
						mtfcc: 'G4110',
						state: 'WV',
						countyName: 'Braxton',
					},
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'WV', countySlug: 'wv/braxton-county' });
		expect(slugs(result)).toEqual(['wv/sutton', 'wv/gassaway']);
	});

	test('merges G4040 towns for Maine Androscoggin when hierarchy children are sparse (production-shaped)', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=me%2Fandroscoggin-county'),
				body: [
					{
						slug: 'me/androscoggin-county',
						name: 'Androscoggin County',
						mtfcc: 'G4020',
						children: [
							{
								slug: 'me/androscoggin-county/sabattus-town',
								name: 'Sabattus Town',
								mtfcc: 'G4040',
								state: 'ME',
								countyName: 'Androscoggin',
							},
							{
								slug: 'me/androscoggin-county/lisbon-town',
								name: 'Lisbon Town',
								mtfcc: 'G4040',
								state: 'ME',
								countyName: 'Androscoggin',
							},
						],
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') &&
					url.includes('state=ME') &&
					url.includes('mtfcc=G4110'),
				body: [
					{
						slug: 'me/lewiston',
						name: 'Lewiston',
						mtfcc: 'G4110',
						state: 'ME',
						countyName: 'Androscoggin',
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') &&
					url.includes('state=ME') &&
					url.includes('mtfcc=G4040'),
				body: [
					{
						slug: 'me/androscoggin-county/auburn-town',
						name: 'Auburn',
						mtfcc: 'G4040',
						state: 'ME',
						countyName: 'Androscoggin',
					},
					{
						slug: 'me/penobscot-county/some-town',
						name: 'Other County Town',
						mtfcc: 'G4040',
						state: 'ME',
						countyName: 'Penobscot',
					},
				],
			},
		]);

		const result = await getCountyChildPlaces({ state: 'ME', countySlug: 'me/androscoggin-county' });
		expect(slugs(result).sort()).toEqual(
			['me/androscoggin-county/auburn-town', 'me/androscoggin-county/lisbon-town', 'me/androscoggin-county/sabattus-town', 'me/lewiston'].sort(),
		);
	});
});

describe('resolveCountySlugForPlace', () => {
	test('matches county name to county place slug', async () => {
		withFetchMock([
			{
				match: url =>
					url.includes('/v1/elections/places?') && url.includes('state=MI') && url.includes('mtfcc=G4020'),
				body: [
					{ slug: 'mi/wayne-county', name: 'Wayne County', mtfcc: 'G4020', state: 'MI' },
					{ slug: 'mi/oakland-county', name: 'Oakland County', mtfcc: 'G4020', state: 'MI' },
				],
			},
		]);

		await expect(resolveCountySlugForPlace('MI', 'Wayne')).resolves.toBe('mi/wayne-county');
	});
});

describe('getCitySlugToCountySlugMap', () => {
	const NC_PLACES: FetchMockResponse[] = [
		{
			match: url =>
				url.includes('/v1/elections/places?') && url.includes('state=NC') && url.includes('mtfcc=G4020'),
			body: [
				{ slug: 'nc/guilford-county', name: 'Guilford County', mtfcc: 'G4020', state: 'NC' },
				{ slug: 'nc/wake-county', name: 'Wake County', mtfcc: 'G4020', state: 'NC' },
			],
		},
		{
			match: url =>
				url.includes('/v1/elections/places?') && url.includes('state=NC') && url.includes('mtfcc=G4110'),
			body: [
				{ slug: 'nc/greensboro', name: 'Greensboro', mtfcc: 'G4110', state: 'NC', countyName: 'Guilford' },
				{ slug: 'nc/nowhere', name: 'Nowhere', mtfcc: 'G4110', state: 'NC', countyName: 'Not A County' },
			],
		},
		{
			match: url =>
				url.includes('/v1/elections/places?') && url.includes('state=NC') && url.includes('mtfcc=G4040'),
			// The feed sends the county name both bare and suffixed.
			body: [{ slug: 'nc/cary', name: 'Cary', mtfcc: 'G4040', state: 'NC', countyName: 'Wake County' }],
		},
	];

	test('maps city and town slugs onto their county slug', async () => {
		withFetchMock(NC_PLACES);

		const map = await getCitySlugToCountySlugMap('nc');

		expect(map.get('nc/greensboro')).toBe('nc/guilford-county');
		expect(map.get('nc/cary')).toBe('nc/wake-county');
	});

	/** An unmappable city has to be absent, so callers fall back rather than guess. */
	test('omits a city whose county name matches no county place', async () => {
		withFetchMock(NC_PLACES);

		const map = await getCitySlugToCountySlugMap('nc');

		expect(map.has('nc/nowhere')).toBe(false);
	});

	/** Louisiana parishes and Alaska boroughs go through canonicalizeCountyEquivalentName. */
	test('matches a parish by its base name', async () => {
		withFetchMock([
			{
				match: url =>
					url.includes('/v1/elections/places?') && url.includes('state=LA') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'la/jefferson-parish', name: 'Jefferson Parish', mtfcc: 'G4020', state: 'LA' }],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') && url.includes('state=LA') && url.includes('mtfcc=G4110'),
				body: [{ slug: 'la/kenner', name: 'Kenner', mtfcc: 'G4110', state: 'LA', countyName: 'Jefferson' }],
			},
		]);

		const map = await getCitySlugToCountySlugMap('LA');

		expect(map.get('la/kenner')).toBe('la/jefferson-parish');
	});
});

/**
 * Connecticut maps nothing from the state-level sweeps — it abolished county
 * government and its county-equivalents became planning regions in 2022 — but
 * the towns are there on the counties. Sitemaps and the search resolver each
 * already walk them; this is the same escape hatch for callers of the map.
 */
describe('getCitySlugToCountySlugMap with walkCountiesWhenEmpty', () => {
	const CT_EMPTY_SWEEP: FetchMockResponse[] = [
		{
			match: url => url.includes('/v1/elections/places?') && url.includes('state=CT') && url.includes('mtfcc=G4020'),
			body: [{ slug: 'ct/fairfield-county', name: 'Fairfield County', mtfcc: 'G4020', state: 'CT' }],
		},
		{
			match: url => url.includes('/v1/elections/places?') && url.includes('slug=ct%2Ffairfield-county'),
			body: [
				{
					slug: 'ct/fairfield-county',
					name: 'Fairfield County',
					children: [
						{ slug: 'ct/stamford', name: 'Stamford', mtfcc: 'G4110' },
						{ slug: 'ct/greenwich-town', name: 'Greenwich', mtfcc: 'G4040' },
						{ slug: 'ct/some-school-district', name: 'Some School District', mtfcc: 'G5420' },
					],
				},
			],
		},
	];

	test('walks the counties for their towns when the sweep maps nothing', async () => {
		withFetchMock(CT_EMPTY_SWEEP);

		const map = await getCitySlugToCountySlugMap('CT', { walkCountiesWhenEmpty: true });

		expect(map.get('ct/stamford')).toBe('ct/fairfield-county');
		expect(map.get('ct/greenwich-town')).toBe('ct/fairfield-county');
	});

	test('places a Connecticut city the walk cannot reach under its known county', async () => {
		withFetchMock([
			...CT_EMPTY_SWEEP,
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=CT') && url.includes('mtfcc=G4110'),
				body: [
					{ slug: 'ct/norwalk', name: 'Norwalk', mtfcc: 'G4110', state: 'CT', countyName: 'Western Connecticut' },
					{ slug: 'ct/nowhere', name: 'Nowhere', mtfcc: 'G4110', state: 'CT', countyName: 'Western Connecticut' },
				],
			},
		]);

		const map = await getCitySlugToCountySlugMap('CT', { walkCountiesWhenEmpty: true });

		expect(map.get('ct/norwalk')).toBe('ct/fairfield-county');
		expect(map.has('ct/nowhere')).toBe(false);
	});

	/** Only municipalities: a school district is not a place the city slot can hold. */
	test('keeps non-municipal children out of the lookup', async () => {
		withFetchMock(CT_EMPTY_SWEEP);

		const map = await getCitySlugToCountySlugMap('CT', { walkCountiesWhenEmpty: true });

		expect(map.has('ct/some-school-district')).toBe(false);
	});

	/** The walk is the fallback, not the path: 50 states must not pay for it. */
	test('does not walk when the sweep mapped something', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=NC') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'nc/guilford-county', name: 'Guilford County', mtfcc: 'G4020', state: 'NC' }],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=NC') && url.includes('mtfcc=G4110'),
				body: [{ slug: 'nc/greensboro', name: 'Greensboro', mtfcc: 'G4110', state: 'NC', countyName: 'Guilford' }],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('includeChildren=true'),
				body: [{ slug: 'nc/guilford-county', children: [{ slug: 'nc/should-not-appear', mtfcc: 'G4110' }] }],
			},
		]);

		const map = await getCitySlugToCountySlugMap('NC', { walkCountiesWhenEmpty: true });

		expect(map.has('nc/should-not-appear')).toBe(false);
	});
});

describe('getCountySlugsByState', () => {
	test('collects the state county-equivalent slugs', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=VA') && url.includes('mtfcc=G4020'),
				body: [
					{ slug: 'va/accomack-county', name: 'Accomack County', mtfcc: 'G4020', state: 'VA' },
					// An independent city is a county-equivalent, and its slug says "city".
					{ slug: 'va/alexandria-city', name: 'Alexandria City', mtfcc: 'G4020', state: 'VA' },
				],
			},
		]);

		await expect(getCountySlugsByState('VA')).resolves.toEqual(
			new Set(['va/accomack-county', 'va/alexandria-city']),
		);
	});
});

/** For the cities a state sweep simply never returns. */
describe('resolveCountySlugForCitySlug', () => {
	test('asks the city for its county, then the county for its slug', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=id%2Fcoeur-dalene'),
				body: [{ slug: 'id/coeur-dalene', name: "Coeur d'Alene", mtfcc: 'G4110', countyName: 'Kootenai' }],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=ID') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'id/kootenai-county', name: 'Kootenai County', mtfcc: 'G4020', state: 'ID' }],
			},
		]);

		await expect(resolveCountySlugForCitySlug('id/coeur-dalene')).resolves.toBe('id/kootenai-county');
	});

	test('resolves to nothing when the place carries no county', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=va%2Fsuffolk'),
				body: [{ slug: 'va/suffolk', name: 'Suffolk', mtfcc: 'G4110' }],
			},
		]);

		await expect(resolveCountySlugForCitySlug('va/suffolk')).resolves.toBeUndefined();
	});
});

describe('resolveRaceElectionHrefs', () => {
	test('returns generic path for LOCAL school district without county expansion', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/races?') && url.includes('ok%2Ftecumseh-public-schools'),
				body: [
					{
						slug: 'ok/tecumseh-public-schools/local-school-board',
						state: 'OK',
						positionLevel: 'LOCAL',
						Place: {
							slug: 'ok/tecumseh-public-schools',
							mtfcc: 'G5420',
							countyName: 'Pottawatomie',
						},
					},
				],
			},
		]);

		await expect(
			resolveRaceElectionHrefs(
				'ok/tecumseh-public-schools/local-school-board',
				'LOCAL',
			),
		).resolves.toEqual({
			positionHref: '/elections/ok/tecumseh-public-schools/position/local-school-board',
		});
	});

	test('expands CITY race to canonical 4-level candidates URL', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/races?') && url.includes('mi%2Fnorthville'),
				body: [
					{
						slug: 'mi/northville/city-legislature',
						state: 'MI',
						positionLevel: 'CITY',
						Place: {
							slug: 'mi/northville',
							mtfcc: 'G4110',
							countyName: 'Wayne',
						},
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') && url.includes('state=MI') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'mi/wayne-county', name: 'Wayne County', mtfcc: 'G4020', state: 'MI' }],
			},
		]);

		await expect(
			resolveRaceElectionHrefs('mi/northville/city-legislature', 'CITY'),
		).resolves.toEqual({
			positionHref: '/elections/mi/wayne-county/northville/position/city-legislature',
		});
	});

	test('expands CITY race when positionLevel is empty string and falls back to race fetch', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/races?') && url.includes('mi%2Fnorthville'),
				body: [
					{
						slug: 'mi/northville/city-legislature',
						state: 'MI',
						positionLevel: 'CITY',
						Place: {
							slug: 'mi/northville',
							mtfcc: 'G4110',
							countyName: 'Wayne',
						},
					},
				],
			},
			{
				match: url =>
					url.includes('/v1/elections/places?') && url.includes('state=MI') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'mi/wayne-county', name: 'Wayne County', mtfcc: 'G4020', state: 'MI' }],
			},
		]);

		await expect(
			resolveRaceElectionHrefs('mi/northville/city-legislature', ''),
		).resolves.toEqual({
			positionHref: '/elections/mi/wayne-county/northville/position/city-legislature',
		});
	});

	test('returns empty object when race slug is missing', async () => {
		await expect(resolveRaceElectionHrefs(undefined)).resolves.toEqual({});
	});

	test('builds state-level paths without race fetch', async () => {
		await expect(resolveRaceElectionHrefs('az/governor', 'STATE')).resolves.toEqual({
			positionHref: '/elections/az/position/governor',
		});
	});
});

describe('isStateIndexDistrictPlace', () => {
	test('filters municipality-like G54xx rows while preserving district-shaped rows', () => {
		expect(
			isStateIndexDistrictPlace({
				name: 'Acton',
				slug: 'me/acton',
				mtfcc: 'G5420',
			}),
		).toBe(false);

		expect(
			isStateIndexDistrictPlace({
				name: 'Union',
				slug: 'me/union',
				mtfcc: 'G5420',
			}),
		).toBe(false);

		expect(
			isStateIndexDistrictPlace({
				name: 'Andover Public Schools',
				slug: 'me/andover-public-schools',
				mtfcc: 'G5420',
			}),
		).toBe(true);

		expect(
			isStateIndexDistrictPlace({
				name: 'RSU 16',
				slug: 'me/rsu-16',
				mtfcc: 'G5420',
			}),
		).toBe(true);

		expect(
			isStateIndexDistrictPlace({
				name: 'Bellows Falls UHSD 27',
				slug: 'vt/bellows-falls-uhsd-27',
				mtfcc: 'G5410',
			}),
		).toBe(true);

		expect(
			isStateIndexDistrictPlace({
				name: 'Washington Central Supervisory Union',
				slug: 'vt/washington-central-supervisory-union',
				mtfcc: 'G5420',
			}),
		).toBe(true);
	});
});

/**
 * `/v1/elections/races` coerces an absent `isPrimary` to `false`, so the unfiltered lookup is really a
 * general-elections-only lookup. Offices that exist in the feed only as a primary row came back
 * empty and their position page 404'd, while the county index page and the "View Position" link
 * on every officeholder's /people profile kept listing them (25 of the 26 dead
 * position-page URLs under /elections in the 2026-09-18 crawl).
 */
describe('getPersonsByIds', () => {
	const ID = 'cccccccc-0000-4000-8000-000000000001';

	test('asks for office terms only when the caller needs them', async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;

		await getPersonsByIds([ID]);
		await getPersonsByIds([ID], { includeOfficeHolders: true });

		expect(calls).toHaveLength(2);
		expect(calls[0]).toContain(`ids=${ID}`);
		expect(calls[0]).not.toContain('includeOfficeHolders');
		expect(calls[1]).toContain('includeOfficeHolders=true');
	});

	/** 500 UUIDs in one URL came back 414 from election-api, and every location page lost its featured people. */
	test('splits a long id list into requests of 200 and merges the answers', async () => {
		const ids = Array.from({ length: 450 }, (_, i) => `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`);
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			const batch = decodeURIComponent(new URL(url).searchParams.get('ids') ?? '').split(',');
			return new Response(JSON.stringify(batch.map(id => ({ id, slug: id.slice(-4) }))), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;

		const persons = await getPersonsByIds([...ids, ids[0]!]);

		expect(calls).toHaveLength(3);
		for (const url of calls) expect(url.length).toBeLessThan(9000);
		expect(persons.map(p => p.id)).toEqual(ids);
	});
});

describe('getRaceBySlug carries the whole race row', () => {
	/** The office display name reads BallotReady's names off this row; no raceColumns is asked for, so the API sends every column. */
	test('positionNames and positionLevel come back without asking for columns', async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return new Response(
				JSON.stringify([
					{ id: 1, slug: 'ca/orange/county-legislature-executive-board', name: 'County Legislature-Executive Board', state: 'CA', electionDate: '2099-11-02', positionLevel: 'COUNTY', positionNames: ['Orange County Board of Supervisors - District 2'] },
				]),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);
		}) as typeof fetch;

		const race = await getRaceBySlug('ca/orange/county-legislature-executive-board');

		expect(calls[0]).not.toContain('raceColumns');
		expect(race?.positionNames).toEqual(['Orange County Board of Supervisors - District 2']);
		expect(race?.positionLevel).toBe('COUNTY');
	});
});

describe('getRaceBySlug falls back to the primary when there is no general', () => {
	const SLUG = 'mn/steele-county/county-auditor';
	const PRIMARY = { slug: SLUG, name: 'County Auditor', electionDate: '2022-08-09', isPrimary: true };
	const GENERAL = { slug: SLUG, name: 'County Auditor', electionDate: '2022-11-08', isPrimary: false };
	// A race still ahead of us, which the upcoming-first request legitimately returns.
	const UPCOMING_GENERAL = { slug: SLUG, name: 'County Auditor', electionDate: '2099-11-02', isPrimary: false };

	function recordingFetch(bodyFor: (url: string) => unknown): string[] {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			return new Response(JSON.stringify(bodyFor(url)), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;
		return calls;
	}

	test('a race with an upcoming general row resolves in a single request', async () => {
		// Only the upcoming-first request may return it: the API would not hand a
		// future race back from a query it does not match, and a mock that
		// answered every URL would hide which path resolved.
		const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [UPCOMING_GENERAL] : []));

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2099-11-02' });
		expect(calls).toHaveLength(1);
		expect(calls[0]).not.toContain('isPrimary');
	});

	test('a race whose general is in the past resolves on the unfiltered read', async () => {
		const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [] : [GENERAL]));

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2022-11-08' });
		// Upcoming, then the unfiltered read, then the three recent-past windows together.
		expect(calls).toHaveLength(5);
		const unfiltered = calls.filter(c => !c.includes('electionDateStart'));
		expect(unfiltered).toHaveLength(1);
		expect(unfiltered[0]).not.toContain('isPrimary');
	});

	test('a primary-only race resolves on the retry rather than 404ing the page', async () => {
		const calls = recordingFetch(url => (url.includes('isPrimary=true') ? [PRIMARY] : []));

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2022-08-09', isPrimary: true });
		// Upcoming, then the unfiltered general, then the primary. No general at all
		// means no window can hold one, so the windows are never asked.
		expect(calls).toHaveLength(3);
		expect(calls[2]).toContain('isPrimary=true');
	});

	test('a slug with no race at all still returns null', async () => {
		const calls = recordingFetch(() => []);

		expect(await getRaceBySlug(SLUG)).toBeNull();
		expect(calls).toHaveLength(3);
	});

	/**
	 * Most of what the crawl asks for is a slug with no race (35,744 of 37,058
	 * /races errors in an hour, ENG-11943). Every window is the unfiltered read
	 * narrowed by date, so an empty unfiltered read means they would all be empty:
	 * asking them anyway spent three more of gp-api's capped machine reads per miss.
	 */
	test('a slug with no general never asks the recent-past windows', async () => {
		const calls = recordingFetch(() => []);

		await getRaceBySlug(SLUG);
		const windows = calls.filter(c => c.includes('electionDateEnd='));
		expect(windows).toEqual([]);
	});

	/**
	 * A failed read is not an empty one. If the unfiltered read is shed or errors,
	 * the windows must still be asked, or a real past race 404s (or shows its
	 * primary) for as long as the page is cached.
	 */
	test('a failed unfiltered read still asks the recent-past windows', async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			const isUnfiltered = !url.includes('electionDateStart=') && !url.includes('isPrimary=');
			if (isUnfiltered) return new Response('shed', { status: 503, headers: { 'retry-after': '1' } });
			const body = url.includes('electionDateEnd=') ? [GENERAL] : [];
			return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2022-11-08', isPrimary: false });
		expect(calls.filter(c => c.includes('electionDateEnd='))).toHaveLength(3);
		expect(calls.some(c => c.includes('isPrimary=true'))).toBe(false);
	});

	test('a failed unfiltered read with empty windows falls back to the primary', async () => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			const isUnfiltered = !url.includes('electionDateStart=') && !url.includes('isPrimary=');
			if (isUnfiltered) return new Response('shed', { status: 503, headers: { 'retry-after': '1' } });
			const body = url.includes('isPrimary=true') ? [PRIMARY] : [];
			return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;

		expect(await getRaceBySlug(SLUG)).toMatchObject({ isPrimary: true });
	});

	/** resolvePlaceRaceElectionDates asks for the general on purpose; a primary would be wrong. */
	test('an explicit isPrimary filter is never second-guessed', async () => {
		const calls = recordingFetch(() => []);

		expect(await getRaceBySlug(SLUG, false, { isPrimary: false })).toBeNull();
		expect(calls).toHaveLength(1);
		expect(calls[0]).toContain('isPrimary=false');
	});
});

/**
 * A slug shared by many races (every California Assembly district is
 * `ca/state-representative`, in every year) comes back from the API as one row
 * picked by id, which put a 2022 race on a page whose candidates were running
 * in 2026. The lookup asks for an upcoming race first and keeps the old answer
 * as the fallback (Emily, 2026-10-06).
 */
describe('getRaceBySlug prefers an upcoming race for a shared slug', () => {
	const SLUG = 'ca/state-representative';
	const OLD = { slug: SLUG, name: 'State Representative', electionDate: '2022-11-08', isPrimary: false };
	const NEXT = { slug: SLUG, name: 'State Representative', electionDate: '2099-11-03', isPrimary: false };

	function recordingFetch(bodyFor: (url: string) => unknown): string[] {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			calls.push(url);
			return new Response(JSON.stringify(bodyFor(url)), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;
		return calls;
	}

	test('asks for upcoming races first, and takes the upcoming one', async () => {
		const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [NEXT] : [OLD]));

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2099-11-03' });
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatch(/electionDateStart=\d{4}-\d{2}-\d{2}/);
	});

	test('the lower bound reaches one day back, so a US election day in progress after midnight UTC is still upcoming', async () => {
		const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [NEXT] : [OLD]));
		await getRaceBySlug(SLUG);
		const sent = /electionDateStart=(\d{4}-\d{2}-\d{2})/.exec(calls[0] ?? '')?.[1];
		const yesterday = new Date();
		yesterday.setUTCDate(yesterday.getUTCDate() - 1);
		expect(sent).toBe(yesterday.toISOString().slice(0, 10));
	});

	test('an office with no race in the last four years still resolves on the unfiltered read', async () => {
		const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [] : [OLD]));

		expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2022-11-08' });
		expect(calls).toHaveLength(5);
	});

	/**
	 * The API keeps the lowest-id row per slug, so once Nov 3, 2026 passed the
	 * unfiltered read put 2022 back on governor and sheriff pages (Emily, 2026-11-12).
	 */
	describe('once the election has passed', () => {
		const JUST_PAST = { slug: SLUG, name: 'State Representative', electionDate: '2026-11-03', isPrimary: false };
		const TWO_YEARS_BACK = { slug: SLUG, name: 'State Representative', electionDate: '2024-11-05', isPrimary: false };

		function windowYears(url: string): number | null {
			const start = /electionDateStart=(\d{4})/.exec(url)?.[1];
			const end = /electionDateEnd=(\d{4})/.exec(url)?.[1];
			return start && end ? Number(end) - Number(start) : null;
		}

		test('takes the race from the last year over the oldest row', async () => {
			const calls = recordingFetch(url => {
				if (!url.includes('electionDateStart=')) return [OLD];
				const years = windowYears(url);
				if (years === null) return [];
				return years <= 1 ? [JUST_PAST] : [TWO_YEARS_BACK];
			});

			expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2026-11-03' });
			expect(calls).toHaveLength(5);
		});

		test('falls back to a wider window when the last year has no race', async () => {
			recordingFetch(url => {
				if (!url.includes('electionDateStart=')) return [OLD];
				const years = windowYears(url);
				if (years === null || years < 2) return [];
				return [TWO_YEARS_BACK];
			});

			expect(await getRaceBySlug(SLUG)).toMatchObject({ electionDate: '2024-11-05' });
		});

		test('every window ends where the upcoming read starts', async () => {
			const calls = recordingFetch(url => (url.includes('electionDateStart=') ? [] : [OLD]));
			await getRaceBySlug(SLUG);
			const upcomingStart = /electionDateStart=(\d{4}-\d{2}-\d{2})/.exec(calls[0] ?? '')?.[1];
			const windows = calls.filter(c => c.includes('electionDateEnd='));

			expect(windows).toHaveLength(3);
			for (const url of windows) {
				expect(/electionDateEnd=(\d{4}-\d{2}-\d{2})/.exec(url)?.[1]).toBe(upcomingStart);
			}
		});
	});

	test('an explicit filter skips the upcoming-first step', async () => {
		const calls = recordingFetch(() => [OLD]);

		expect(await getRaceBySlug(SLUG, false, { isPrimary: false })).toMatchObject({ electionDate: '2022-11-08' });
		expect(calls).toHaveLength(1);
		expect(calls[0]).not.toContain('electionDateStart');
	});
});

/** Each candidacy carries its own race so a card's seat comes from its own district row (Emily, 2026-10-06). */
describe('getCandidacies asks for each candidacy\u2019s race', () => {
	test('every filter form includes the race', async () => {
		const calls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;

		await getCandidacies({ raceSlug: 'mi/state-senator' });
		await getCandidacies({ positionId: '11111111-1111-4111-8111-111111111111' });
		expect(calls).toHaveLength(2);
		for (const url of calls) expect(url).toContain('includeRace=true');
	});

	test('with no filter at all it makes no request', async () => {
		let called = false;
		globalThis.fetch = (async () => {
			called = true;
			return new Response('[]');
		}) as unknown as typeof fetch;
		expect(await getCandidacies({})).toEqual([]);
		expect(called).toBe(false);
	});
});

describe('getRemovedPersonIds', () => {
	const isUnlistedFeed = (url: string) => url.includes('/v1/public-person-profiles/unlisted');

	test('returns the removed ids lowercased so callers can match case-insensitively', async () => {
		withFetchMock([
			{
				match: isUnlistedFeed,
				body: [{ personId: 'AB12CD34-0000-0000-0000-000000000001' }, { personId: 'ef56' }, { personId: '' }, {}],
			},
		]);

		expect(await getRemovedPersonIds()).toEqual(new Set(['ab12cd34-0000-0000-0000-000000000001', 'ef56']));
	});

	test('returns an empty set — not null — when nobody is removed, so cards keep their photos', async () => {
		withFetchMock([{ match: isUnlistedFeed, body: [] }]);

		expect(await getRemovedPersonIds()).toEqual(new Set());
	});

	// The three fail-soft branches below all collapse to null, which callers read as
	// "assume everyone is removed" and drop every card photo.
	test('returns null when the feed is an envelope rather than a bare array', async () => {
		withFetchMock([{ match: isUnlistedFeed, body: { data: [{ personId: 'ab12' }] } }]);

		expect(await getRemovedPersonIds()).toBeNull();
	});

	test('returns null when gp-api errors', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		withFetchMock([{ match: isUnlistedFeed, body: [], status: 500 }]);

		expect(await getRemovedPersonIds()).toBeNull();
		errorSpy.mockRestore();
	});

	test('returns null when the feed is unreachable', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		globalThis.fetch = (async () => {
			throw new Error('ECONNREFUSED');
		}) as unknown as typeof fetch;

		expect(await getRemovedPersonIds()).toBeNull();
		errorSpy.mockRestore();
	});
});

describe('gp-api person-profile reads carry the service credential', () => {
	const PERSON_ID = 'ab12cd34-0000-0000-0000-000000000001';

	function captureFetch(status: number, body: unknown): Array<{ url: string; init?: RequestInit }> {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
		return calls;
	}

	const authorizationOf = (init?: RequestInit) => new Headers(init?.headers).get('authorization');

	test('the render gate, the removal list, and the published list all send the bearer', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		const calls = captureFetch(200, []);

		await getPublicPersonProfileStatus(PERSON_ID);
		await getRemovedPersonIds();
		await getPublishedPersonProfileIds();

		expect(calls.map(c => new URL(c.url).pathname)).toEqual([
			'/v1/public-person-profiles',
			'/v1/public-person-profiles/unlisted',
			'/v1/public-person-profiles/published',
		]);
		for (const call of calls) expect(authorizationOf(call.init)).toBe('Bearer service-token');
	});

	// The cache lives in a URL-keyed unstable_cache, not the fetch, so the header
	// never enters the key; the fetch itself is no-store.
	test('the render gate caches by URL with its per-person tag, and the fetch stays out of the Next fetch cache', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		process.env['NEXT_RUNTIME'] = 'nodejs';
		const calls = captureFetch(200, {});

		await getPublicPersonProfileStatus(PERSON_ID);

		expect(lastCacheCall.keyParts).toEqual(['gp-api-json', calls[0]?.url, '3600', `person:${PERSON_ID}`]);
		expect(lastCacheCall.options).toEqual({ revalidate: 3600, tags: [`person:${PERSON_ID}`] });
		expect(calls[0]?.init?.cache).toBe('no-store');
		expect((calls[0]?.init as { next?: unknown }).next).toBeUndefined();
	});

	test('the removal list caches by URL with its removals tag and 1-hour revalidate', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		process.env['NEXT_RUNTIME'] = 'nodejs';
		const calls = captureFetch(200, []);

		await getRemovedPersonIds();

		expect(lastCacheCall.keyParts).toEqual(['gp-api-json', calls[0]?.url, '3600', 'people-removals']);
		expect(lastCacheCall.options).toEqual({ revalidate: 3600, tags: ['people-removals'] });
	});

	test('the published list caches by URL with its published tag and 1-hour revalidate', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		process.env['NEXT_RUNTIME'] = 'nodejs';
		const calls = captureFetch(200, []);

		await getPublishedPersonProfileIds();

		expect(lastCacheCall.keyParts).toEqual(['gp-api-json', calls[0]?.url, '3600', 'people-published']);
		expect(lastCacheCall.options).toEqual({ revalidate: 3600, tags: ['people-published'] });
	});

	test('a 410 from the render gate is gone and a 404 is absent', async () => {
		captureFetch(410, {});
		expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'gone' });
		captureFetch(404, {});
		expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'absent' });
	});

	test('the render gate maps removed and unpublished bodies', async () => {
		captureFetch(200, { removed: true });
		expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'removed' });
		captureFetch(200, { unpublished: true });
		expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'unpublished' });
	});

	for (const status of [401, 403]) {
		test(`a ${status} from the render gate fails closed to removed, without retrying`, async () => {
			process.env['GP_API_SERVICE_TOKEN'] = 'expired-token';
			const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
			const calls = captureFetch(status, { message: 'Unauthorized' });

			expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'removed' });
			expect(calls).toHaveLength(1);
			expect(errorSpy.mock.calls.some(call => String(call[0]).includes(`gp-api auth failure ${status}`))).toBe(true);
			errorSpy.mockRestore();
		});
	}

	test('a non-auth 4xx from the render gate still falls back to absent', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		captureFetch(400, {});

		expect(await getPublicPersonProfileStatus(PERSON_ID)).toEqual({ status: 'absent' });
		errorSpy.mockRestore();
	});

	test('a 401 on the removal list still fails closed to null', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		captureFetch(401, { message: 'Unauthorized' });

		expect(await getRemovedPersonIds()).toBeNull();
		errorSpy.mockRestore();
	});

	test('with no token, sends no Authorization header and warns once', async () => {
		__resetElectionApiAuthForTests();
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		const calls = captureFetch(200, []);

		await getPublicPersonProfileStatus(PERSON_ID);
		await getRemovedPersonIds();
		await getPublishedPersonProfileIds();

		for (const call of calls) expect(authorizationOf(call.init)).toBeNull();
		expect(errorSpy.mock.calls.filter(call => String(call[0]).includes('No GP_API_SERVICE_TOKEN or Vercel OIDC token'))).toHaveLength(1);
		errorSpy.mockRestore();
	});
});

describe('gp-api voter-density and public-campaigns reads carry the service credential', () => {
	const PERSON_ID = 'ab12cd34-0000-0000-0000-000000000002';
	const CAMPAIGN_PARAMS = { raceId: 'race-1', firstName: 'Ada', lastName: 'Lovelace' };

	function captureFetch(status: number, body: unknown): Array<{ url: string; init?: RequestInit }> {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
		return calls;
	}

	const authorizationOf = (init?: RequestInit) => new Headers(init?.headers).get('authorization');

	test('voter-density and public-campaigns both send the bearer', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		const calls = captureFetch(200, {});

		await getVoterDensityForDistrict(PERSON_ID);
		await findCampaignByRace(CAMPAIGN_PARAMS);

		expect(calls.map(c => new URL(c.url).pathname)).toEqual(['/v1/public-person-profiles/voter-density', '/v1/public-campaigns']);
		for (const call of calls) expect(authorizationOf(call.init)).toBe('Bearer service-token');
	});

	// The density surface is rebuilt by the nightly election load, so it carries
	// the election-data tag as well as the person's own.
	test('voter-density caches by URL with its per-person and election-data tags and 1-hour revalidate', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		process.env['NEXT_RUNTIME'] = 'nodejs';
		const calls = captureFetch(404, {});

		expect(await getVoterDensityForDistrict(PERSON_ID)).toBeNull();
		expect(calls).toHaveLength(1);
		expect(lastCacheCall.keyParts).toEqual(['gp-api-json', calls[0]?.url, '3600', `person:${PERSON_ID}`, 'election-data']);
		expect(lastCacheCall.options).toEqual({ revalidate: 3600, tags: [`person:${PERSON_ID}`, 'election-data'] });
	});

	test('public-campaigns sets no revalidate, so Next does not cache it at runtime', async () => {
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		const calls = captureFetch(200, {});

		await findCampaignByRace(CAMPAIGN_PARAMS);

		expect((calls[0]?.init as { next?: unknown }).next).toBeUndefined();
	});

	test('voter-density retries a 5xx', async () => {
		const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
		const calls = captureFetch(503, {});

		expect(await getVoterDensityForDistrict(PERSON_ID)).toBeNull();
		expect(calls).toHaveLength(3);
		errorSpy.mockRestore();
	}, 10_000);

	for (const status of [401, 403]) {
		test(`a ${status} from voter-density or public-campaigns logs an auth failure and resolves to null, without retrying`, async () => {
			process.env['GP_API_SERVICE_TOKEN'] = 'expired-token';
			const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
			const calls = captureFetch(status, { message: 'Unauthorized' });

			expect(await getVoterDensityForDistrict(PERSON_ID)).toBeNull();
			expect(await findCampaignByRace(CAMPAIGN_PARAMS)).toBeNull();
			expect(calls).toHaveLength(2);
			expect(errorSpy.mock.calls.filter(call => String(call[0]).includes(`gp-api auth failure ${status}`))).toHaveLength(2);
			errorSpy.mockRestore();
		});
	}

	test('with no token, sends no Authorization header', async () => {
		const calls = captureFetch(200, {});

		await getVoterDensityForDistrict(PERSON_ID);
		await findCampaignByRace(CAMPAIGN_PARAMS);

		expect(calls).toHaveLength(2);
		for (const call of calls) expect(authorizationOf(call.init)).toBeNull();
	});
});

describe('getPersonMergeSurvivorId', () => {
	const RETIRED = '11111111-1111-1111-1111-111111111111';
	const SURVIVOR = '22222222-2222-2222-2222-222222222222';
	const isMergeLookup = (url: string) => url.includes(`/v1/elections/person-merges/${RETIRED}`);

	test('returns the survivor for a purged duplicate', async () => {
		withFetchMock([
			{ match: isMergeLookup, body: { retiredId: RETIRED, survivingId: SURVIVOR } },
		]);

		expect(await getPersonMergeSurvivorId(RETIRED)).toBe(SURVIVOR);
	});

	// Overwhelmingly the common case: the id was simply never retired, which
	// election-api answers with a 404. Only a real merge row may forward a URL.
	test('returns null when the id was never retired', async () => {
		withFetchMock([{ match: isMergeLookup, body: null, status: 404 }]);

		expect(await getPersonMergeSurvivorId(RETIRED)).toBeNull();
	});

	test('returns null rather than a partial row when survivingId is absent', async () => {
		withFetchMock([{ match: isMergeLookup, body: { retiredId: RETIRED } }]);

		expect(await getPersonMergeSurvivorId(RETIRED)).toBeNull();
	});
});

describe('getPersonMergeSurvivorChain', () => {
	const R = '11111111-1111-1111-1111-111111111111';
	const S = '22222222-2222-2222-2222-222222222222';
	const T = '33333333-3333-3333-3333-333333333333';
	const mergeFor = (id: string) => (url: string) => url.includes(`/v1/elections/person-merges/${id}`);

	test('returns nothing for an id that was never retired', async () => {
		withFetchMock([{ match: mergeFor(R), body: null, status: 404 }]);

		expect(await getPersonMergeSurvivorChain(R)).toEqual([]);
	});

	test('stops at the terminal survivor', async () => {
		withFetchMock([
			{ match: mergeFor(R), body: { survivingId: S } },
			{ match: mergeFor(S), body: null, status: 404 },
		]);

		expect(await getPersonMergeSurvivorChain(R)).toEqual([S]);
	});

	// The stale-cache case. Our answer for R is cached under R's own tag, so a
	// later purge of S busts S's tag and not R's: the cached hop points at
	// someone already gone. Re-asking about S is what reaches T.
	test('keeps walking when the cached survivor was itself purged later', async () => {
		withFetchMock([
			{ match: mergeFor(R), body: { survivingId: S } },
			{ match: mergeFor(S), body: { survivingId: T } },
			{ match: mergeFor(T), body: null, status: 404 },
		]);

		expect(await getPersonMergeSurvivorChain(R)).toEqual([S, T]);
	});

	test('does not spin on a row that points at itself', async () => {
		withFetchMock([{ match: mergeFor(R), body: { survivingId: R } }]);

		expect(await getPersonMergeSurvivorChain(R)).toEqual([]);
	});

	test('does not spin on a cycle between two ids', async () => {
		withFetchMock([
			{ match: mergeFor(R), body: { survivingId: S } },
			{ match: mergeFor(S), body: { survivingId: R } },
		]);

		// S only: R is where we started, and the caller has already tried it.
		expect(await getPersonMergeSurvivorChain(R)).toEqual([S]);
	});

	test('bounds the walk on an unterminated chain', async () => {
		// Every id forwards to a fresh one, so only the hop cap stops this.
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			const id = url.slice(url.lastIndexOf('/') + 1);
			return new Response(JSON.stringify({ survivingId: `${id}-next` }), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;

		expect((await getPersonMergeSurvivorChain(R)).length).toBe(3);
	});
});

describe('getFeaturedCities', () => {
	const nextYear = new Date().getFullYear() + 1;
	const city = (slug: string, name: string, races: number, mtfcc = 'G4110') => ({
		slug,
		name,
		mtfcc,
		state: 'TN',
		countyName: 'Davidson',
		Races: Array.from({ length: races }, (_, i) => ({
			id: `${slug}-${i}`,
			slug: `${slug}-race-${i}`,
			electionDate: `${nextYear}-11-03`,
		})),
	});

	test('ranks the cities of a county and links them under that county', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fdavidson-county'),
				body: [
					{
						slug: 'tn/davidson-county',
						name: 'Davidson County',
						mtfcc: 'G4020',
						children: [city('tn/davidson-county/belle-meade', 'Belle Meade', 1), city('tn/davidson-county/nashville', 'Nashville', 4)],
					},
				],
			},
			{
				// The same two cities in the state list, at the shorter slug the API uses
				// there: they must merge into one card each, not duplicate.
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110'),
				body: [city('tn/nashville', 'Nashville', 4), city('tn/belle-meade', 'Belle Meade', 1)],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/davidson-county' });
		expect(result).toEqual([
			{ name: 'Nashville', stateAbbreviation: 'TN', openElectionsCount: 4, href: '/elections/tn/davidson-county/nashville', kind: 'city' },
			{ name: 'Belle Meade', stateAbbreviation: 'TN', openElectionsCount: 1, href: '/elections/tn/davidson-county/belle-meade', kind: 'city' },
		]);
	});

	// Connecticut's cities carry a planning region and are no county's child, so only the
	// known county places them in the carousel beside the towns.
	test('features a Connecticut city under its known county', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=ct%2Fhartford-county'),
				body: [{ slug: 'ct/hartford-county', name: 'Hartford County', mtfcc: 'G4020', children: [{ ...city('ct/hartford-county/avon-town', 'Avon Town', 1, 'G4040'), countyName: 'Capitol' }] }],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110'),
				body: [{ ...city('ct/hartford', 'Hartford', 5), countyName: 'Capitol' }, { ...city('ct/stamford', 'Stamford', 3), countyName: 'Western Connecticut' }],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'CT', countySlug: 'ct/hartford-county' });
		expect(result.map(card => card.href)).toEqual(['/elections/ct/hartford-county/hartford', '/elections/ct/hartford-county/avon-town']);
	});

	// Alcorn County, MS featured "District 5, MS" as a city: a supervisors district holding a
	// school board seat.
	test('never features a numbered county election district', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fdavidson-county'),
				body: [
					{
						slug: 'tn/davidson-county',
						name: 'Davidson County',
						mtfcc: 'G4020',
						children: [city('tn/davidson-county/district-5', 'District 5', 6, 'G4040'), city('tn/davidson-county/nashville', 'Nashville', 4)],
					},
				],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/davidson-county' });
		expect(result.map(card => card.name)).toEqual(['Nashville']);
	});

	test('leaves the page’s own city out of its neighbours', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fdavidson-county'),
				body: [
					{
						slug: 'tn/davidson-county',
						name: 'Davidson County',
						mtfcc: 'G4020',
						children: [city('tn/davidson-county/nashville', 'Nashville', 4), city('tn/davidson-county/belle-meade', 'Belle Meade', 1)],
					},
				],
			},
		]);

		const result = await getFeaturedCities({
			stateCode: 'TN',
			countySlug: 'tn/davidson-county',
			citySlug: 'tn/davidson-county/nashville',
		});
		expect(result.map(c => c.name)).toEqual(['Belle Meade']);
	});

	test('sweeps the state on a state page and resolves each city’s county for the link', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=TN') && url.includes('mtfcc=G4110'),
				body: [city('tn/nashville', 'Nashville', 4)],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=TN') && url.includes('mtfcc=G4040'),
				body: [city('tn/smallville', 'Smallville', 2, 'G4040')],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('state=TN') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'tn/davidson-county', name: 'Davidson County', mtfcc: 'G4020', state: 'TN' }],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN' });
		expect(result).toEqual([
			{ name: 'Nashville', stateAbbreviation: 'TN', openElectionsCount: 4, href: '/elections/tn/davidson-county/nashville', kind: 'city' },
			{ name: 'Smallville', stateAbbreviation: 'TN', openElectionsCount: 2, href: '/elections/tn/davidson-county/smallville', kind: 'town' },
		]);
	});

	/**
	 * The patchy-hierarchy case: a county returns only some of its cities as
	 * children and the rest appear only in the state list. Both sources have to be
	 * merged, or the carousel ranks an incomplete set and can omit a city that the
	 * page's own city list (from getCountyChildPlaces, which merges) still shows.
	 */
	test('merges cities the county hierarchy omits, and keeps other counties out', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fdavidson-county'),
				body: [
					{
						slug: 'tn/davidson-county',
						name: 'Davidson County',
						mtfcc: 'G4020',
						children: [city('tn/davidson-county/belle-meade', 'Belle Meade', 1)],
					},
				],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110'),
				body: [
					city('tn/nashville', 'Nashville', 6),
					{ ...city('tn/franklin', 'Franklin', 9), countyName: 'Williamson' },
				],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/davidson-county' });
		expect(result.map(c => c.name)).toEqual(['Nashville', 'Belle Meade']);
		expect(result[0]?.href).toBe('/elections/tn/davidson-county/nashville');
	});

	/**
	 * The same hierarchy gap at its extreme: a county whose children come back empty,
	 * leaving the state sweep as the only source of cities. Everything then rests on
	 * matching each city's `countyName` to the county slug through
	 * `canonicalizeCountyEquivalentName`, so this uses a name whose casing and suffix
	 * differ from the slug ("DeKalb" vs `tn/dekalb-county`).
	 */
	test('falls back to the state sweep for a childless county, narrowed by county name', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fdekalb-county'),
				body: [{ slug: 'tn/dekalb-county', name: 'DeKalb County', mtfcc: 'G4020', state: 'TN', children: [] }],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110'),
				body: [
					{ ...city('tn/smithville', 'Smithville', 5), countyName: 'DeKalb' },
					{ ...city('tn/alexandria', 'Alexandria', 2), countyName: 'DeKalb' },
					{ ...city('tn/nashville', 'Nashville', 14), countyName: 'Davidson' },
				],
			},
			{
				// Towns sweep separately from cities and are just as much a featured
				// city — in New England they are the primary local unit.
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4040'),
				body: [
					{ ...city('tn/dekalb-county/dowelltown', 'Dowelltown', 3, 'G4040'), countyName: 'DeKalb' },
					{ ...city('tn/bedford-county/shelbyville', 'Shelbyville', 7, 'G4040'), countyName: 'Bedford' },
				],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'tn/dekalb-county', name: 'DeKalb County', mtfcc: 'G4020', state: 'TN' }],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/dekalb-county' });
		expect(result.map(c => c.name)).toEqual(['Smithville', 'Dowelltown', 'Alexandria']);
		expect(result.map(c => c.href)).toEqual([
			'/elections/tn/dekalb-county/smithville',
			'/elections/tn/dekalb-county/dowelltown',
			'/elections/tn/dekalb-county/alexandria',
		]);
	});

	test('does not sweep the state for a school district, which has no cities', async () => {
		let sweeps = 0;
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fsome-school-district'),
				body: [{ slug: 'tn/some-school-district', name: 'Some School District', mtfcc: 'G5420', state: 'TN', children: [] }],
			},
			{
				match: url => {
					const isSweep = url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110');
					if (isSweep) sweeps += 1;
					return isSweep;
				},
				body: [city('tn/nashville', 'Nashville', 4)],
			},
		]);

		expect(await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/some-school-district' })).toEqual([]);
		expect(sweeps).toBe(0);
	});

	/**
	 * A city page lives at /elections/<state>/<county>/<city>, so a card that can
	 * only manage /elections/<state>/<city> is read as a county, fails to resolve,
	 * and lands the reader back on the state page they came from. Better no card.
	 */
	test('skips a city whose county cannot be resolved, and promotes the next one', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4110'),
				body: [
					{ ...city('tn/mystery-city', 'Mystery City', 20), countyName: undefined },
					city('tn/nashville', 'Nashville', 4),
				],
			},
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('mtfcc=G4020'),
				body: [{ slug: 'tn/davidson-county', name: 'Davidson County', mtfcc: 'G4020', state: 'TN' }],
			},
		]);

		const result = await getFeaturedCities({ stateCode: 'TN', count: 1 });
		expect(result).toEqual([
			{ name: 'Nashville', stateAbbreviation: 'TN', openElectionsCount: 4, href: '/elections/tn/davidson-county/nashville', kind: 'city' },
		]);
	});

	test('returns nothing when the place has no cities with elections', async () => {
		withFetchMock([
			{
				match: url => url.includes('/v1/elections/places?') && url.includes('slug=tn%2Fempty-county'),
				body: [
					{
						slug: 'tn/empty-county',
						name: 'Empty County',
						mtfcc: 'G4020',
						children: [{ slug: 'tn/empty-county/nowhere', name: 'Nowhere', mtfcc: 'G4110', state: 'TN', countyName: 'Empty', Races: [] }],
					},
				],
			},
		]);

		expect(await getFeaturedCities({ stateCode: 'TN', countySlug: 'tn/empty-county' })).toEqual([]);
	});
});

describe('election reads go to gp-api', () => {
	function recordFetches(bodyFor: (url: string) => unknown): string[] {
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			urls.push(url);
			return new Response(JSON.stringify(bodyFor(url)), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;
		return urls;
	}

	test('list reads walk gp-api pages', async () => {
		const urls = recordFetches(url => {
			const page = Number(new URL(url).searchParams.get('page'));
			const size = page === 1 ? ELECTION_PAGE_SIZE : 3;
			return Array.from({ length: size }, (_, i) => ({ slug: `wy/place-${page}-${i}` }));
		});

		const places = await getPlacesByState({ state: 'wy' });

		expect(places).toHaveLength(ELECTION_PAGE_SIZE + 3);
		expect(urls).toHaveLength(2);
		for (const url of urls) {
			expect(url).toContain('/v1/elections/places?');
			expect(url).toContain(`pageSize=${ELECTION_PAGE_SIZE}`);
		}
	});

	test('single reads go to gp-api', async () => {
		const urls = recordFetches(() => ({ survivingId: 'survivor-1' }));

		await expect(getPersonMergeSurvivorId('retired-1')).resolves.toBe('survivor-1');

		expect(urls).toHaveLength(1);
		expect(urls[0]).toContain('/v1/elections/person-merges/retired-1');
	});

	test('district names ask for excludeInvalid=false', async () => {
		const urls = recordFetches(() => []);

		await getDistrictNames({ L2DistrictType: 'City', state: 'wy', electionYear: 2026 });

		expect(urls[0]).toContain('excludeInvalid=false');
	});
});

describe('Vercel OIDC token', () => {
	const PERSON_ID = 'ab12cd34-0000-0000-0000-000000000003';

	test('every gp-api read sends the request OIDC token', async () => {
		const oidcToken = fakeVercelOidcToken('request');
		setVercelRequestOidcToken(oidcToken);
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;

		await getPersonByPersonId(PERSON_ID);
		await getPublicPersonProfileStatus(PERSON_ID);
		await getRemovedPersonIds();
		await getPublishedPersonProfileIds();
		await getVoterDensityForDistrict(PERSON_ID);
		await findCampaignByRace({ raceId: 'race-1', firstName: 'Ada', lastName: 'Lovelace' });

		expect(calls.map(c => new URL(c.url).pathname)).toEqual([
			`/v1/elections/persons/${PERSON_ID}`,
			'/v1/public-person-profiles',
			'/v1/public-person-profiles/unlisted',
			'/v1/public-person-profiles/published',
			'/v1/public-person-profiles/voter-density',
			'/v1/public-campaigns',
		]);
		for (const call of calls) expect(new Headers(call.init?.headers).get('authorization')).toBe(`Bearer ${oidcToken}`);
	});
});

describe('pairCensusCityTwins', () => {
	const place = (slug: string, name: string, mtfcc: string, countyName = 'Gage') => ({ slug, name, mtfcc, countyName });

	// Slug shapes as election-api returns them: the twin's carries the county, the city's does not.
	test('pairs "X city" county subdivision with the city it duplicates', () => {
		const city = place('ne/beatrice', 'Beatrice', 'G4110');
		const twin = place('ne/gage-county/beatrice-city', 'Beatrice city', 'G4040');
		expect(pairCensusCityTwins([city, twin])).toEqual([{ twin, city }]);
	});

	test('accepts the capitalized descriptor MA and MI use, and city names ending in City', () => {
		const palmer = place('ma/palmer-town', 'Palmer Town', 'G4110', 'Hampden');
		const palmerTwin = place('ma/hampden-county/palmer-town-city', 'Palmer Town City', 'G4040', 'Hampden');
		const imlay = place('mi/imlay-city', 'Imlay City', 'G4110', 'Lapeer');
		const imlayTwin = place('mi/lapeer-county/imlay-city-city', 'Imlay City City', 'G4040', 'Lapeer');
		expect(pairCensusCityTwins([palmer, palmerTwin, imlay, imlayTwin])).toEqual([
			{ twin: palmerTwin, city: palmer },
			{ twin: imlayTwin, city: imlay },
		]);
	});

	// New York and Wisconsin towns are governments of their own, not filler twins.
	test('never pairs a town or township with the city of the same name', () => {
		const city = place('ny/ithaca', 'Ithaca', 'G4110', 'Tompkins');
		expect(pairCensusCityTwins([city, place('ny/tompkins-county/ithaca-town', 'Ithaca town', 'G4040', 'Tompkins')])).toEqual([]);
	});

	test('needs a G4040 twin in the same county, the -city slug and the city name', () => {
		const city = place('ne/beatrice', 'Beatrice', 'G4110');
		expect(pairCensusCityTwins([city, place('ne/gage-county/beatrice-city', 'Beatrice city', 'G4110')])).toEqual([]);
		expect(pairCensusCityTwins([city, place('ne/gage-county/beatrice-city', 'Beatrice city', 'G4040', 'Lancaster')])).toEqual([]);
		expect(pairCensusCityTwins([city, place('ne/gage-county/beatricecity', 'Beatrice city', 'G4040')])).toEqual([]);
		expect(pairCensusCityTwins([city, place('ne/gage-county/beatrice-city', 'Blue Springs city', 'G4040')])).toEqual([]);
	});

	test('matches a county name with or without the County suffix', () => {
		const city = place('ne/beatrice', 'Beatrice', 'G4110', 'Gage County');
		const twin = place('ne/gage-county/beatrice-city', 'Beatrice city', 'G4040', 'Gage');
		expect(pairCensusCityTwins([city, twin])).toEqual([{ twin, city }]);
	});

	// Jersey City is a city with no twin: there is no plain "Jersey" city to fold it into.
	test('leaves a -city slug with no plain city alone', () => {
		expect(pairCensusCityTwins([place('nj/jersey-city', 'Jersey City', 'G4110', 'Hudson')])).toEqual([]);
		expect(pairCensusCityTwins([place('ne/holt-county/oneill-city', "O'Neill city", 'G4040', 'Holt')])).toEqual([]);
	});
});

describe('knownCountySlugForCity', () => {
	test('places a Connecticut city in its historical county, and nothing else', () => {
		expect(knownCountySlugForCity('ct/hartford')).toBe('ct/hartford-county');
		expect(knownCountySlugForCity('CT/Stamford')).toBe('ct/fairfield-county');
		expect(knownCountySlugForCity('ct/hartford-county/hartford')).toBeUndefined();
		expect(knownCountySlugForCity('nc/greensboro')).toBeUndefined();
		expect(knownCountySlugForCity(undefined)).toBeUndefined();
	});
});

describe('pairCensusTownTwins', () => {
	const place = (slug: string, name: string, mtfcc: string, countyName = 'Greater Bridgeport') => ({ slug, name, mtfcc, countyName });

	test('pairs a Connecticut city with the town of its name in its county', () => {
		const city = place('ct/bridgeport', 'Bridgeport', 'G4110');
		const twin = place('ct/fairfield-county/bridgeport-town', 'Bridgeport Town', 'G4040');
		expect(pairCensusTownTwins([city, twin])).toEqual([{ twin, city }]);
	});

	test('needs the town in the city county, a -town slug and the city name', () => {
		const city = place('ct/bridgeport', 'Bridgeport', 'G4110');
		expect(pairCensusTownTwins([city, place('ct/new-haven-county/bridgeport-town', 'Bridgeport Town', 'G4040')])).toEqual([]);
		expect(pairCensusTownTwins([city, place('ct/fairfield-county/bridgeport-town', 'Bridgeport Town', 'G4110')])).toEqual([]);
		expect(pairCensusTownTwins([city, place('ct/fairfield-county/bridgeport', 'Bridgeport Town', 'G4040')])).toEqual([]);
		expect(pairCensusTownTwins([city, place('ct/fairfield-county/bridgeport-town', 'Trumbull Town', 'G4040')])).toEqual([]);
	});

	// A New York town beside the city of its name is a government of its own.
	test('never pairs a town with a city outside the known list', () => {
		const city = place('ny/ithaca', 'Ithaca', 'G4110', 'Tompkins');
		expect(pairCensusTownTwins([city, place('ny/tompkins-county/ithaca-town', 'Ithaca town', 'G4040', 'Tompkins')])).toEqual([]);
	});
});

describe('holdsOnlyTownClerk', () => {
	test('is true only for a town holding nothing but its town clerk', () => {
		const clerk = { slug: 'ct/fairfield-county/bridgeport-town/town-clerk-as-separate-from-city-clerk-ct-only' };
		expect(holdsOnlyTownClerk([clerk])).toBe(true);
		// Derby's town row holds the city government (Nov 2026), so it never folds.
		expect(holdsOnlyTownClerk([{ slug: 'ct/new-haven-county/derby-town/city-executive-mayor' }])).toBe(false);
		expect(holdsOnlyTownClerk([clerk, { slug: 'ct/new-london-county/groton-town/town-meeting-board' }])).toBe(false);
		expect(holdsOnlyTownClerk([])).toBe(false);
	});
});

describe('hasTownshipRace', () => {
	test('spots a township office by level or by position slug', () => {
		expect(hasTownshipRace([{ slug: 'mn/elba-city/township-clerk', positionLevel: 'LOCAL' }])).toBe(true);
		expect(hasTownshipRace([{ slug: 'wi/brookfield-city/supervisor', positionLevel: 'TOWNSHIP' }])).toBe(true);
		expect(hasTownshipRace([{ slug: 'ne/beatrice-city/airport-district-board', positionLevel: 'LOCAL' }])).toBe(false);
		expect(hasTownshipRace([])).toBe(false);
	});
});

describe('isCountyElectionDistrictPlace', () => {
	test('spots a numbered district filed as a town', () => {
		expect(isCountyElectionDistrictPlace({ slug: 'ms/alcorn-county/district-1', name: 'District 1' })).toBe(true);
		expect(isCountyElectionDistrictPlace({ slug: 'tn/bradley-county/district-12', name: 'District 12' })).toBe(true);
		// Louisiana parish constables are elected by ward or district, filed the same way.
		expect(isCountyElectionDistrictPlace({ slug: 'la/bossier-parish/district-5', name: 'District 5' })).toBe(true);
	});

	test('leaves real places with district in the name alone', () => {
		expect(isCountyElectionDistrictPlace({ slug: 'ms/alcorn-county/kossuth', name: 'Kossuth' })).toBe(false);
		expect(isCountyElectionDistrictPlace({ slug: 'pa/district-township', name: 'District township' })).toBe(false);
		expect(isCountyElectionDistrictPlace({ slug: 'ca/district-1-water', name: 'District 1 Water' })).toBe(false);
		expect(isCountyElectionDistrictPlace({ slug: 'ms/alcorn-county/district-1', name: 'Corinth' })).toBe(false);
	});
});

describe('getCountyElectionDistricts', () => {
	test('reads only the numbered districts, each with its races', async () => {
		const requested: string[] = [];
		withFetchMock([
			{
				match: url => {
					if (url.includes('/v1/elections/places?')) requested.push(new URL(url).searchParams.get('slug') ?? '');
					return url.includes('slug=ms%2Falcorn-county%2Fdistrict-1');
				},
				body: [{ slug: 'ms/alcorn-county/district-1', name: 'District 1', Races: [{ slug: 'ms/alcorn-county/district-1/local-school-board' }] }],
			},
		]);

		const result = await getCountyElectionDistricts([
			{ slug: 'ms/alcorn-county/district-1', name: 'District 1', mtfcc: 'G4040' },
			{ slug: 'ms/alcorn-county/kossuth', name: 'Kossuth', mtfcc: 'G4110' },
		] as never);

		expect(requested).toEqual(['ms/alcorn-county/district-1']);
		expect(result.map(r => r.districtData.Races?.map(race => race.slug))).toEqual([['ms/alcorn-county/district-1/local-school-board']]);
	});
});

/**
 * gp-api sheds machine reads with 503 and Retry-After when the election-db
 * budget is full. On 2026-12-01 every refused render re-asked twice, tripling
 * the load gp-api had just refused (ENG-11826).
 */
describe('a shed read is not retried', () => {
	const busy = () => new Response('{"message":"Election data is busy"}', { status: 503, headers: { 'retry-after': '10' } });

	test('an election read answered 503 with Retry-After asks once', async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			return busy();
		}) as unknown as typeof fetch;

		expect(await getRaceBySlug('ca/state-representative', false, { isPrimary: false })).toBeNull();
		expect(calls).toBe(1);
	});

	test('voter density answered 503 with Retry-After asks once', async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			return busy();
		}) as unknown as typeof fetch;

		expect(await getVoterDensityForDistrict('cccccccc-0000-4000-8000-000000000001')).toBeNull();
		expect(calls).toBe(1);
	});

	test('a 503 without Retry-After is still retried', async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			return new Response('down', { status: 503 });
		}) as unknown as typeof fetch;

		expect(await getVoterDensityForDistrict('cccccccc-0000-4000-8000-000000000002')).toBeNull();
		expect(calls).toBe(3);
	});
});

import { afterEach, describe, expect, test } from 'bun:test';
import { loadPersonProfile } from './peopleProfile';
import { buildPeopleFetchMock, fixtureForState, PERSON_ID } from '~/testing/peopleProfileFixtures';
import type { PersonOfficeHolder } from '~/types/people';

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

const SENATE = 'G5210';
const COUNTY = 'G4020';

const row = (over: Partial<PersonOfficeHolder>): PersonOfficeHolder => ({
	id: over.personId ?? 'row',
	positionName: null,
	normalizedPositionName: null,
	officeTitle: null,
	partyNames: [],
	startAt: null,
	endAt: null,
	termDateSpecificity: null,
	isCurrent: true,
	isAppointed: null,
	numberOfSeats: null,
	state: 'ME',
	subAreaName: null,
	subAreaValue: null,
	websiteUrl: null,
	officePhone: null,
	officeEmail: null,
	mailingCity: null,
	mailingState: null,
	geoId: '23025',
	...over,
});

const NEIGHBOUR = '11111111-1111-1111-1111-111111111111';
const PAST_HOLDER = '22222222-2222-2222-2222-222222222222';
const SHERIFF = '33333333-3333-3333-3333-333333333333';

async function nearbyFor(officeMtfcc: string | null, officeholders: PersonOfficeHolder[]) {
	const fixture = fixtureForState('B');
	const ownOffice = row({ personId: PERSON_ID, officeTitle: 'State Senator', mtfcc: officeMtfcc });
	const base = buildPeopleFetchMock({ ...fixture, person: { ...fixture.person, OfficeHolders: [ownOffice] } });
	const officeholderQueries: URL[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		if (url.pathname.endsWith('/officeholders')) {
			officeholderQueries.push(url);
			return { ok: true, status: 200, json: async () => officeholders } as unknown as Response;
		}
		return base(input, init);
	}) as unknown as typeof fetch;
	const view = await loadPersonProfile(PERSON_ID);
	return { names: view?.nearbyOfficials.map((card) => card.subtitle), officeholderQueries };
}

describe('Nearby Officials', () => {
	test('asks for current terms and drops a past holder of the seat if one comes back anyway', async () => {
		const { names, officeholderQueries } = await nearbyFor(SENATE, [
			row({ personId: NEIGHBOUR, officeTitle: 'State Senator', mtfcc: SENATE }),
			row({ personId: PAST_HOLDER, officeTitle: 'State Representative', mtfcc: SENATE, isCurrent: false, endAt: '2022-12-01' }),
		]);
		expect(officeholderQueries.map((url) => url.searchParams.get('isCurrent'))).toEqual(['true']);
		expect(names).toEqual(['State Senator']);
	});

	test('drops a county row that only shares the district geo id', async () => {
		const { names } = await nearbyFor(SENATE, [
			row({ personId: NEIGHBOUR, officeTitle: 'State Senator', mtfcc: SENATE }),
			row({ personId: SHERIFF, officeTitle: 'Somerset County Sheriff', mtfcc: COUNTY }),
		]);
		expect(names).toEqual(['State Senator']);
	});

	test('keeps every current row when the profile office has no geography type', async () => {
		const { names } = await nearbyFor(null, [
			row({ personId: NEIGHBOUR, officeTitle: 'State Senator', mtfcc: SENATE }),
			row({ personId: SHERIFF, officeTitle: 'Somerset County Sheriff', mtfcc: COUNTY }),
		]);
		expect(names).toEqual(['State Senator', 'Somerset County Sheriff']);
	});
});

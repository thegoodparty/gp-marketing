import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { CandidacyItem } from '~/types/elections';
import type { PersonItem, PersonOfficeHolder, PublicPersonProfile } from '~/types/people';
import {
	buildBreadcrumbTrail,
	buildNearbyOfficialCards,
	buildOtherCandidateCards,
	candidateAvatarUrl,
	districtTag,
	composeView,
	deriveElectionsIndexTier,
	extractPersonId,
	isThinProfile,
	personPartyNames,
	resolveProfileState,
	type PersonPersona,
	withoutRetentionQuestion,
} from './peopleProfile';
import { buildPersonSlug, buildPersonSlugFromBase } from './personSlug';
import { buildElectionPositionHrefFromRaceSlug } from './electionsHelpers';
import { classifyParty, isMajorParty, orderPartyNames } from './party';

const PID = '11111111-1111-1111-1111-111111111111';

const VENDOR_PHOTO = 'https://assets.civicengine.com/uploads/candidate/headshot/693945/693945.jpg';
const CLAIMED_PHOTO = 'https://cdn.example.com/own-photo.jpg';

describe('candidateAvatarUrl', () => {
	test('serves the vendor photo when nobody asked for a takedown', () => {
		expect(candidateAvatarUrl(PID, VENDOR_PHOTO, null, new Set<string>())).toBe(VENDOR_PHOTO);
	});

	test('prefers the claimed avatar over the vendor photo', () => {
		expect(candidateAvatarUrl(PID, VENDOR_PHOTO, CLAIMED_PHOTO, new Set<string>())).toBe(CLAIMED_PHOTO);
	});

	test('drops the photo of a removed person, claimed avatar included', () => {
		const removed = new Set([PID]);
		expect(candidateAvatarUrl(PID, VENDOR_PHOTO, null, removed)).toBeNull();
		expect(candidateAvatarUrl(PID, VENDOR_PHOTO, CLAIMED_PHOTO, removed)).toBeNull();
	});

	test('drops every photo when the removals feed is unreadable', () => {
		expect(candidateAvatarUrl(PID, VENDOR_PHOTO, null, null)).toBeNull();
	});

	test('matches the removal set case-insensitively', () => {
		expect(candidateAvatarUrl(PID.toUpperCase(), VENDOR_PHOTO, null, new Set([PID]))).toBeNull();
	});

	test('has no photo to place when the feeds carry none', () => {
		expect(candidateAvatarUrl(PID, null, undefined, new Set<string>())).toBeNull();
	});
});
const NO_REMOVALS: ReadonlySet<string> = new Set();

function makeOffice(o: Partial<PersonOfficeHolder> = {}): PersonOfficeHolder {
	return {
		id: 'o1',
		positionName: null,
		normalizedPositionName: null,
		officeTitle: null,
		partyNames: [],
		startAt: null,
		endAt: null,
		termDateSpecificity: null,
		isCurrent: null,
		isAppointed: null,
		numberOfSeats: null,
		state: null,
		subAreaName: null,
		subAreaValue: null,
		websiteUrl: null,
		officePhone: null,
		officeEmail: null,
		mailingCity: null,
		mailingState: null,
		...o,
	};
}

function makePerson(p: Partial<PersonItem> = {}): PersonItem {
	return {
		id: 'p1',
		slug: 'x',
		firstName: null,
		middleName: null,
		lastName: null,
		nickname: null,
		suffix: null,
		fullName: null,
		bioText: null,
		headshotUrl: null,
		websiteUrl: null,
		linkedinUrl: null,
		facebookUrl: null,
		twitterUrl: null,
		instagramUrl: null,
		state: null,
		...p,
	};
}

function makeOverlay(o: Partial<PublicPersonProfile> = {}): PublicPersonProfile {
	return {
		personId: PID,
		displayName: null,
		roleTitleOverride: null,
		bioOverride: null,
		coverImageUrl: null,
		avatarUrl: null,
		whyRunning: null,
		accomplishments: null,
		recentExperience: null,
		publicEmail: null,
		publicPhone: null,
		officePhone: null,
		websiteUrl: null,
		governmentWebsiteUrl: null,
		instagramUrl: null,
		tiktokUrl: null,
		facebookUrl: null,
		twitterUrl: null,
		linkedinUrl: null,
		defaultTransparency: null,
		publishedAt: null,
		updatedAt: '2026-01-01T00:00:00.000Z',
		issues: [],
		...o,
	};
}

describe('composeView recent experience', () => {
	test('unclaimed candidate: spine candidacies populate Recent Experience', () => {
		const person = makePerson({
			firstName: 'Jane',
			lastName: 'Public',
			state: 'CA',
			Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Independent', state: 'CA' }],
		});
		const view = composeView(PID, person, null);
		expect(view.recentExperience).toEqual([
			{ title: 'Candidate for Mayor', organization: null, term: null, status: 'Candidate', href: null },
		]);
	});

	test('candidacy election date surfaces as the term year and sorts by recency', () => {
		const person = makePerson({
			state: 'CA',
			// Older office term + a more recent candidacy: the candidacy leads.
			OfficeHolders: [
				makeOffice({
					officeTitle: 'City Council',
					state: 'CA',
					startAt: '2016-01-01',
					endAt: '2020-01-01',
				}),
			],
			Candidacies: [
				{ id: 'c1', positionName: 'Mayor', state: 'CA', Race: { electionDate: '2024-11-05' } },
			],
		});
		const view = composeView(PID, person, null);
		expect(view.recentExperience).toEqual([
			{ title: 'Candidate for Mayor', organization: null, term: '2024', status: 'Candidate', href: null },
			{ title: 'City Council', organization: null, term: '2016 – 2020', status: null, href: null },
		]);
	});

	test('claimed authored experience overrides the spine list', () => {
		const person = makePerson({ Candidacies: [{ id: 'c1', positionName: 'Mayor' }] });
		const overlay = makeOverlay({
			publishedAt: '2026-01-01T00:00:00.000Z',
			recentExperience: [
				{ title: 'City Council Member', organization: 'Springfield', term: '2021-2025', source: 'user' },
			],
		});
		const view = composeView(PID, person, overlay);
		expect(view.recentExperience).toEqual([
			{ title: 'City Council Member', organization: 'Springfield', term: '2021-2025', status: null, href: null },
		]);
	});

	test('removal strips authored experience back to the civics spine', () => {
		const person = makePerson({ Candidacies: [{ id: 'c1', positionName: 'Mayor', state: 'CA' }] });
		const overlay = makeOverlay({
			recentExperience: [{ title: 'Authored, should be stripped', source: 'user' }],
		});
		const view = composeView(PID, person, overlay, { removed: true });
		expect(view.recentExperience).toEqual([
			{ title: 'Candidate for Mayor', organization: null, term: null, status: 'Candidate', href: null },
		]);
	});
});

/**
 * "View Position" is the row's only link, and its label promises the
 * `/elections` position page — the same destination the breadcrumb's position
 * crumb carries. It shipped pointing at `/candidate/<slug>` instead, so the
 * button took voters to the candidate's own page rather than the seat.
 */
describe('Recent Experience links to the position page, not the candidate page', () => {
	const POSITION_HREF = '/elections/al/lee/auburn/position/city-council-ward-5';
	const CANDIDACY_SLUG = 'toshiro-jackson/auburn-city-council-ward-5';

	const runningFor = (over: Record<string, unknown> = {}) =>
		makePerson({
			state: 'AL',
			Candidacies: [
				{
					id: 'c1',
					slug: CANDIDACY_SLUG,
					positionName: 'Auburn City Council - Ward 5',
					state: 'AL',
					Race: { electionDate: '2026-11-03' },
					...over,
				},
			],
		});

	test('the row for the resolved race points at that position page', () => {
		const view = composeView(PID, runningFor(), null, { positionHref: POSITION_HREF });

		expect(view.recentExperience[0]?.href).toBe(POSITION_HREF);
	});

	/**
	 * The reported bug, pinned by destination rather than by absence: any href
	 * under `/candidate/` here is the old wrong link, whatever its slug.
	 */
	test('never points at the candidate page', () => {
		const view = composeView(PID, runningFor(), null, { positionHref: POSITION_HREF });

		for (const row of view.recentExperience) {
			expect(row.href ?? '').not.toStartWith('/candidate/');
		}
	});

	/**
	 * The position href is resolved from whichever candidacy the loader fetched
	 * in full, so it describes that race alone. A second candidacy carries no
	 * race slug of its own (election-api nests only `Race.electionDate`), and
	 * hanging this href on it would point at the wrong seat.
	 */
	test('a candidacy the position href does not describe stays unlinked', () => {
		const person = makePerson({
			state: 'AL',
			Candidacies: [
				{
					id: 'c1',
					slug: CANDIDACY_SLUG,
					positionName: 'Auburn City Council - Ward 5',
					state: 'AL',
					Race: { electionDate: '2026-11-03' },
				},
				{
					id: 'c2',
					slug: 'toshiro-jackson/lee-county-commission',
					positionName: 'Lee County Commission',
					state: 'AL',
					Race: { electionDate: '2022-11-08' },
				},
			],
		});

		const view = composeView(PID, person, null, { positionHref: POSITION_HREF });
		const byTitle = new Map(view.recentExperience.map((r) => [r.title, r.href]));

		expect(byTitle.get('Candidate for Auburn City Council - Ward 5')).toBe(POSITION_HREF);
		expect(byTitle.get('Candidate for Lee County Commission')).toBeNull();
	});

	/**
	 * The requirement is parity with the breadcrumb, so assert against what the
	 * trail actually builds rather than against a hand-written path: if the
	 * elections route shape changes, both move together or this fails.
	 */
	test('matches the destination the breadcrumb position crumb uses', () => {
		const raceSlug = 'al/lee/auburn/city-council-ward-5';
		const trail = buildBreadcrumbTrail({
			displayName: 'Toshiro Jackson',
			stateCode: 'AL',
			raceSlug,
			positionLevel: 'CITY',
			positionName: 'Auburn City Council - Ward 5',
		});
		const crumbHref = trail.find((c) => c.label === 'Auburn City Council - Ward 5')?.href ?? null;

		const view = composeView(PID, runningFor(), null, { positionHref: crumbHref });

		expect(crumbHref).not.toBeNull();
		expect(view.recentExperience[0]?.href).toBe(crumbHref);
	});

	test('renders no link when no position page resolves', () => {
		const view = composeView(PID, runningFor(), null, {});

		expect(view.recentExperience[0]?.href).toBeNull();
	});
});

/**
 * Once election-api nests each candidacy's own race slug (omni#1425) and
 * flattens the office's onto each term, every row can reach its own position
 * page — not just the one candidacy the loader fetched in full.
 */
describe('Recent Experience links every row it has a race slug for', () => {
	/** The canonical builder, so these assert parity rather than a hand-written path. */
	const expectedHref = (slug: string, positionLevel: string) =>
		buildElectionPositionHrefFromRaceSlug({ slug, positionLevel });

	test('each candidacy links to its own race, not to the primary one', () => {
		const current = 'al/lee/auburn/city-council-ward-5';
		const older = 'al/lee/lee-county-commission';
		const person = makePerson({
			state: 'AL',
			Candidacies: [
				{
					id: 'c1',
					slug: 'toshiro-jackson/auburn-city-council-ward-5',
					positionName: 'Auburn City Council - Ward 5',
					state: 'AL',
					Race: { electionDate: '2026-11-03', slug: current, positionLevel: 'CITY' },
				},
				{
					id: 'c2',
					slug: 'toshiro-jackson/lee-county-commission',
					positionName: 'Lee County Commission',
					state: 'AL',
					Race: { electionDate: '2022-11-08', slug: older, positionLevel: 'COUNTY' },
				},
			],
		});

		const view = composeView(PID, person, null, {});
		const byTitle = new Map(view.recentExperience.map((r) => [r.title, r.href]));

		expect(byTitle.get('Candidate for Auburn City Council - Ward 5')).toBe(
			expectedHref(current, 'CITY'),
		);
		expect(byTitle.get('Candidate for Lee County Commission')).toBe(expectedHref(older, 'COUNTY'));
		// Distinct races must not collapse onto one destination.
		expect(byTitle.get('Candidate for Auburn City Council - Ward 5')).not.toBe(
			byTitle.get('Candidate for Lee County Commission'),
		);
	});

	/**
	 * A pure officeholder has no candidacy to borrow a slug from, so the term's
	 * own `positionSlug` is the only route to their seat's page.
	 */
	test('an office term links through the slug flattened onto it', () => {
		const slug = 'ca/los-angeles/mayor';
		const person = makePerson({
			state: 'CA',
			OfficeHolders: [
				makeOffice({
					officeTitle: 'Mayor',
					state: 'CA',
					startAt: '2022-01-01',
					isCurrent: true,
					positionSlug: slug,
					positionLevel: 'CITY',
				}),
			],
		});

		const view = composeView(PID, person, null, {});

		expect(view.recentExperience[0]?.href).toBe(expectedHref(slug, 'CITY'));
	});

	test('an office term with no race stays unlinked', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ officeTitle: 'Mayor', state: 'CA', startAt: '2022-01-01' })],
		});

		const view = composeView(PID, person, null, {});

		expect(view.recentExperience[0]?.href).toBeNull();
	});

	/**
	 * Serving and running at once, for two different offices (a school board
	 * member running for county attorney, 2026-10-12): the hero's held-office
	 * line needs the seat's own page, which is not the race the page's context
	 * (`positionHref`) follows. The seat's link is the one its Recent Experience
	 * row already carries.
	 */
	test('the held office links to its own seat, not to the race being run', () => {
		const seat = 'mn/olmsted/rochester/school-board-position-3';
		const race = 'mn/olmsted/olmsted-county-attorney';
		const person = makePerson({
			state: 'MN',
			OfficeHolders: [
				makeOffice({
					officeTitle: 'Rochester School Board - Position 3',
					state: 'MN',
					startAt: '2023-01-01',
					isCurrent: true,
					positionSlug: seat,
					positionLevel: 'CITY',
				}),
			],
			Candidacies: [
				{
					id: 'c1',
					positionName: 'Olmsted County Attorney',
					state: 'MN',
					// Clock-derived so the race stays upcoming and the persona stays 'both'.
					Race: { electionDate: `${new Date().getUTCFullYear() + 1}-11-03`, slug: race, positionLevel: 'COUNTY' },
				},
			],
		});

		const view = composeView(PID, person, null, { positionHref: expectedHref(race, 'COUNTY') });

		expect(view.persona).toBe('both');
		expect(view.currentOfficeHref).toContain('/elections/');
		expect(view.currentOfficeHref).toBe(expectedHref(seat, 'CITY') ?? null);
		expect(view.currentOfficeHref).not.toBe(view.positionHref);
		const byTitle = new Map(view.recentExperience.map((r) => [r.title, r.href]));
		expect(byTitle.get('Rochester School Board - Position 3')).toBe(expectedHref(seat, 'CITY'));
	});

	test('a held office with no race leaves the hero line unlinked', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ officeTitle: 'Mayor', state: 'CA', startAt: '2022-01-01', isCurrent: true })],
		});

		expect(composeView(PID, person, null, {}).currentOfficeHref).toBeNull();
	});

	/**
	 * The fallback when no county lookup is available (see the county-expansion
	 * block below, which is what the loader actually does). A CITY slug carrying
	 * no county segment resolves to a county-depth URL that 308s to the canonical
	 * four-level path (redirectCityRaceToFourLevelUrl), so it is a working link,
	 * not a broken one.
	 *
	 * The sitemap deliberately suppresses these (`skipUnmappedCity`) because a
	 * sitemap should advertise canonical URLs rather than redirects. An in-page
	 * link is the opposite case: the breadcrumb's position crumb builds this very
	 * href from the same helper, so suppressing it here would leave the row
	 * unlinked while the crumb directly above it still worked — the exact
	 * inconsistency this whole change set exists to remove.
	 */
	test('a city slug with no county segment links, matching the breadcrumb', () => {
		const slug = 'ca/beverly-hills/city-legislature';
		const person = makePerson({
			state: 'CA',
			Candidacies: [
				{
					id: 'c1',
					slug: 'jane-doe-city-council',
					positionName: 'City Council',
					state: 'CA',
					Race: { electionDate: '2026-11-03', slug, positionLevel: 'CITY' },
				},
			],
		});

		const crumbHref = buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: 'CA',
			raceSlug: slug,
			positionLevel: 'CITY',
			positionName: 'City Council',
		}).find((c) => c.label === 'City Council')?.href;

		const view = composeView(PID, person, null, {});

		expect(crumbHref).toBe('/elections/ca/beverly-hills/position/city-legislature');
		expect(view.recentExperience[0]?.href).toBe(crumbHref);
	});

	/**
	 * A race slug that omits its state slides the place name into the state slot, so
	 * `st-george/city-legislature` (St. George, Louisiana) built
	 * `/elections/st-george/position/city-legislature`. One profile carried it on both of its
	 * rows, the current term and the 2025 candidacy, which is how a single page put two dead
	 * "View Position" links in the 2026-09-18 crawl.
	 */
	test('a slug with no state code renders unlinked on every row that carries it', () => {
		const person = makePerson({
			state: 'LA',
			Candidacies: [
				{
					id: 'c1',
					slug: 'jane-doe/st-george-city-council',
					positionName: 'City Council',
					state: 'LA',
					Race: { electionDate: '2025-11-15', slug: 'st-george/city-legislature', positionLevel: 'CITY' },
				},
			],
			OfficeHolders: [
				{
					id: 'o1',
					positionName: 'City Council',
					normalizedPositionName: 'City Council',
					officeTitle: 'St. George City Council - At Large',
					partyNames: [],
					startAt: '2025-01-01',
					endAt: '2029-01-01',
					termDateSpecificity: null,
					isCurrent: true,
					isAppointed: null,
					numberOfSeats: null,
					state: 'LA',
					subAreaName: null,
					subAreaValue: null,
					websiteUrl: null,
					officePhone: null,
					officeEmail: null,
					mailingCity: null,
					mailingState: null,
					positionSlug: 'st-george/city-legislature',
					positionLevel: 'CITY',
				},
			],
		});

		const view = composeView(PID, person, null, {});

		expect(view.recentExperience).toHaveLength(2);
		for (const row of view.recentExperience) {
			expect(row.href).toBeNull();
		}
	});

	/**
	 * Slugs come from a dbt macro and can be too short to place. Linking anyway
	 * would point "View Position" at a 404, which is worse than no link.
	 */
	test('a slug that resolves to no page renders unlinked, not a 404', () => {
		const person = makePerson({
			state: 'CA',
			Candidacies: [
				{
					id: 'c1',
					slug: 'jane-doe-mayor',
					positionName: 'Mayor',
					state: 'CA',
					Race: { electionDate: '2026-11-03', slug: 'ca', positionLevel: 'CITY' },
				},
			],
		});

		const view = composeView(PID, person, null, {});

		expect(expectedHref('ca', 'CITY')).toBeUndefined();
		expect(view.recentExperience[0]?.href).toBeNull();
	});
});

/**
 * Every /elections link a profile emits comes out of a race slug, and a city
 * race's slug omits its county — so each one landed on the pre-restructuring URL
 * and 308'd (~36,900 internal links across ~4,800 destinations, 2026-09-14
 * crawl). The loader resolves one city → county lookup and hands it to all three
 * surfaces; these assert on the canonical path, since a redirect is exactly what
 * the assertions have to exclude.
 */
describe('county-less city race slugs resolve to the canonical /elections URL', () => {
	const LOOKUP = new Map([
		['nc/greensboro', 'nc/guilford-county'],
		['nc/cary', 'nc/wake-county'],
	]);

	const trailFor = (raceSlug: string, positionLevel: string | null, lookup = LOOKUP) =>
		buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: 'NC',
			raceSlug,
			positionLevel,
			positionName: 'Mayor',
			citySlugToCountySlug: lookup,
		});

	test('the breadcrumb names the county and links the four-level position page', () => {
		const trail = trailFor('nc/greensboro/mayor', 'CITY');

		expect(trail.map((c) => c.label)).toEqual([
			'Elections',
			'North Carolina',
			'Guilford County',
			'Greensboro',
			'Mayor',
			'Jane Doe',
		]);
		expect(trail.map((c) => c.href)).toEqual([
			'/elections',
			'/elections/nc',
			'/elections/nc/guilford-county',
			'/elections/nc/guilford-county/greensboro',
			'/elections/nc/guilford-county/greensboro/position/mayor',
			undefined,
		]);
	});

	/**
	 * The feed leaves `positionLevel` blank often enough that keying only off
	 * CITY/LOCAL would leave those links redirecting. A hit in the lookup is
	 * itself proof the segment is a city place, so it is enough on its own.
	 */
	test('a city race with no level still expands', () => {
		const crumb = trailFor('nc/greensboro/mayor', null).at(-2);

		expect(crumb?.href).toBe('/elections/nc/guilford-county/greensboro/position/mayor');
	});

	test('a county race is left alone — its slug already carries the county', () => {
		const trail = trailFor('nc/guilford-county/sheriff', 'COUNTY');

		expect(trail.at(-2)?.href).toBe('/elections/nc/guilford-county/position/sheriff');
		expect(trail.map((c) => c.label)).not.toContain('Guilford County Sheriff');
	});

	test('a slug the lookup cannot place keeps the redirecting link rather than none', () => {
		const trail = trailFor('nc/unlisted-village/mayor', 'CITY');

		expect(trail.at(-2)?.href).toBe('/elections/nc/unlisted-village/position/mayor');
	});

	test('"Recent Experience" rows expand too, candidacies and office terms alike', () => {
		const person = makePerson({
			state: 'NC',
			Candidacies: [
				{
					id: 'c1',
					slug: 'jane-doe-mayor',
					positionName: 'Mayor',
					state: 'NC',
					Race: { electionDate: '2026-11-03', slug: 'nc/greensboro/mayor', positionLevel: 'CITY' },
				},
			],
			OfficeHolders: [
				makeOffice({
					officeTitle: 'Town Council',
					state: 'NC',
					startAt: '2020-01-01',
					positionSlug: 'nc/cary/town-council',
					positionLevel: 'CITY',
				}),
			],
		});

		const view = composeView(PID, person, null, { citySlugToCountySlug: LOOKUP });
		const byTitle = new Map(view.recentExperience.map((r) => [r.title, r.href]));

		expect(byTitle.get('Candidate for Mayor')).toBe(
			'/elections/nc/guilford-county/greensboro/position/mayor',
		);
		expect(byTitle.get('Town Council')).toBe(
			'/elections/nc/wake-county/cary/position/town-council',
		);
	});

	/**
	 * A joint city office carries a subplace segment (`buildSubplaceRaceSlug`),
	 * and the API omits the county there too — so these need the same expansion.
	 */
	test('a joint-office subplace slug expands to the five-level URL', () => {
		const trail = trailFor('nc/greensboro/ward-1/council-joint', 'CITY');

		expect(trail.at(-2)?.href).toBe(
			'/elections/nc/guilford-county/greensboro/ward-1/position/council-joint',
		);
	});

	/**
	 * A district-shaped third segment is a district inside a city, which the
	 * resolver routes without a county on purpose. Expanding it would invent a
	 * URL depth that has no page.
	 */
	test('a district inside a city is not county-expanded', () => {
		const trail = trailFor('nc/greensboro/school-district-3/board', 'CITY');

		expect(trail.at(-2)?.href).toBe(
			'/elections/nc/greensboro/school-district-3/position/board',
		);
	});

	test('no link anywhere on the page points at a county-less city URL', () => {
		const raceSlug = 'nc/greensboro/mayor';
		const person = makePerson({
			state: 'NC',
			Candidacies: [
				{
					id: 'c1',
					slug: 'jane-doe-mayor',
					positionName: 'Mayor',
					state: 'NC',
					Race: { electionDate: '2026-11-03', slug: raceSlug, positionLevel: 'CITY' },
				},
			],
		});

		const view = composeView(PID, person, null, {
			citySlugToCountySlug: LOOKUP,
			positionHref: '/elections/nc/guilford-county/greensboro/position/mayor',
			breadcrumb: trailFor(raceSlug, 'CITY'),
		});

		const hrefs = [
			view.positionHref,
			...view.breadcrumb.map((c) => c.href),
			...view.recentExperience.map((r) => r.href),
		].filter((href): href is string => Boolean(href));

		expect(hrefs.length).toBeGreaterThan(3);
		for (const href of hrefs) {
			expect(href).not.toStartWith('/elections/nc/greensboro');
		}
	});
});

describe('extractPersonId', () => {
	test('extracts the trailing UUID from a slug', () => {
		expect(extractPersonId(`jane-doe-${PID}`)).toBe(PID);
	});

	test('lowercases the extracted UUID', () => {
		expect(extractPersonId(`jane-doe-${PID.toUpperCase()}`)).toBe(PID);
	});

	test('returns null when there is no trailing UUID', () => {
		expect(extractPersonId('jane-doe')).toBeNull();
	});
});

describe('buildPersonSlug', () => {
	// id8 = first 8 hex of PID.
	const ID8 = '11111111';

	test('builds first-last-<id8>', () => {
		expect(buildPersonSlug('Jane Doe', PID)).toBe(`jane-doe-${ID8}`);
	});

	test('strips punctuation and diacritics', () => {
		expect(buildPersonSlug("José O'Brien-Smith", PID)).toBe(`jose-obrien-smith-${ID8}`);
	});

	/**
	 * The mart's Person.slug deletes apostrophes and periods instead of folding
	 * them to a separator, and a base that disagrees is answered with a 307 to the
	 * real slug. These four shapes are the ones the live candidacy feed actually
	 * produces: an elided prefix, a curly apostrophe from a CMS round-trip,
	 * dotted initials, and an interior apostrophe inside a hyphenated surname.
	 */
	test.each([
		["Robert O'Brien", 'robert-obrien'],
		['Anthony D’Amelio', 'anthony-damelio'],
		['T.J. McSparrin', 'tj-mcsparrin'],
		["Katherine Prudhomme-O'Brien", 'katherine-prudhomme-obrien'],
	])('deletes apostrophes and periods rather than splitting on them: %s', (name, base) => {
		expect(buildPersonSlug(name, PID)).toBe(`${base}-${ID8}`);
	});

	/**
	 * NFKD decomposes none of the apostrophe-shaped characters, so each one has to
	 * be listed explicitly or it falls through to the separator rule. U+02BB is the
	 * okina, the correctly-encoded apostrophe in Hawaiian names.
	 */
	test.each([
		['U+2018 left curly', 'Anthony D‘Amelio'],
		['U+2019 right curly', 'Anthony D’Amelio'],
		['U+02BB okina', 'Anthony DʻAmelio'],
		['U+02BC modifier letter', 'Anthony DʼAmelio'],
	])('deletes the %s apostrophe too', (_label, name) => {
		expect(buildPersonSlug(name, PID)).toBe(`anthony-damelio-${ID8}`);
	});

	test('falls back to just the id suffix when the name has no slug chars', () => {
		expect(buildPersonSlug('!!!', PID)).toBe(ID8);
	});
});

describe('buildPersonSlugFromBase', () => {
	const ID8 = '11111111';

	test('appends the suffix to a name-derived base', () => {
		expect(buildPersonSlugFromBase('jane-doe', PID)).toBe(`jane-doe-${ID8}`);
	});

	// The election-api mart mints `Person.slug` with the suffix already on it. This
	// is the case that shipped doubled (`jane-doe-11111111-11111111`) and put a
	// redirect hop in front of every clean person URL.
	test('leaves a mart slug that already carries the suffix alone', () => {
		expect(buildPersonSlugFromBase(`jane-doe-${ID8}`, PID)).toBe(`jane-doe-${ID8}`);
	});

	test('is idempotent under repeated application', () => {
		const once = buildPersonSlugFromBase('jane-doe', PID);
		expect(buildPersonSlugFromBase(once, PID)).toBe(once);
	});

	// A base that slugified away to nothing yields the bare suffix; feeding that
	// back in must not produce `11111111-11111111`.
	test('does not double a base that is only the suffix', () => {
		expect(buildPersonSlugFromBase(ID8, PID)).toBe(ID8);
	});

	test('still appends when the base merely contains the suffix mid-string', () => {
		expect(buildPersonSlugFromBase(`${ID8}-jane`, PID)).toBe(`${ID8}-jane-${ID8}`);
	});
});

describe('a race on the ballot today is still being run', () => {
	const runningToday = makePerson({
		fullName: 'Jane Doe',
		OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'State Senate' })],
		Candidacies: [{ id: 'c1', positionName: 'Governor', party: 'Independent', Race: { electionDate: '2026-11-03' } }],
	});

	afterEach(() => setSystemTime());

	// The reported bug: from 7pm Eastern on Nov 2 these profiles read as already run.
	for (const [label, iso] of [
		['7pm Eastern the evening before', '2026-11-03T00:00:00Z'],
		['polls closing in Hawaii and Alaska', '2026-11-04T06:00:00Z'],
		['a minute before midnight Pacific', '2026-11-04T07:59:00Z'],
	] as const) {
		test(`${label}`, () => {
			setSystemTime(new Date(iso));
			const view = composeView(PID, runningToday, null);
			expect(view.persona).toBe('both');
			expect(view.secondaryRoleTitle).toBe('Candidate for Governor');
		});
	}

	test('the race is past once the Pacific day is over', () => {
		setSystemTime(new Date('2026-11-04T08:00:00Z'));
		expect(composeView(PID, runningToday, null).persona).toBe('officeholder');
	});
});

describe('composeView persona resolution', () => {
	test('candidate: has a candidacy and no current office', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Independent' }] }),
			null,
		);
		expect(view.persona).toBe('candidate');
		expect(view.roleTitle).toBe('Candidate for Mayor');
		expect(view.party).toBe('Independent');
	});

	test('officeholder: currently in office, not running', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })] }),
			null,
		);
		expect(view.persona).toBe('officeholder');
		expect(view.roleTitle).toBe('City Council');
	});

	test('both: currently in office AND running', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [{ id: 'c1', positionName: 'Mayor' }],
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })],
			}),
			null,
		);
		expect(view.persona).toBe('both');
	});

	// The officeholder feed lags the candidacy feed, so an incumbent's term row
	// can be missing while BallotReady already flags the run as an incumbent's.
	test('both: candidacy flagged incumbent with no officeholder row', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [
					{ id: 'c1', positionName: 'ANC 8C08', isIncumbent: true, Race: { electionDate: '2099-11-05' } },
				],
			}),
			null,
		);
		expect(view.persona).toBe('both');
		expect(view.roleTitle).toBe('Candidate for ANC 8C08');
		expect(view.secondaryRoleTitle).toBeNull();
		expect(view.termLabel).toBeNull();
	});

	test('both: a flagged incumbent with only a past term does not show that term', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [
					{ id: 'c1', positionName: 'ANC 8C08', isIncumbent: true, Race: { electionDate: '2099-11-05' } },
				],
				OfficeHolders: [
					makeOffice({ isCurrent: false, startAt: '2014-01-01', endAt: '2018-01-01', subAreaValue: 'Ward 3' }),
				],
			}),
			null,
		);
		expect(view.persona).toBe('both');
		expect(view.roleTitle).toBe('Candidate for ANC 8C08');
		expect(view.termLabel).toBeNull();
		expect(view.districtLabel).toBeNull();
	});

	test('candidate: no incumbent flag and no officeholder row is unchanged', () => {
		for (const isIncumbent of [false, null, undefined]) {
			const view = composeView(
				PID,
				makePerson({
					fullName: 'Jane Doe',
					Candidacies: [{ id: 'c1', positionName: 'ANC 8C08', isIncumbent, Race: { electionDate: '2099-11-05' } }],
				}),
				null,
			);
			expect(view.persona).toBe('candidate');
		}
	});

	test('an incumbent flag on a race that already happened does not make someone incumbent', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [{ id: 'c1', positionName: 'ANC 8C08', isIncumbent: true, Race: { electionDate: '2020-11-05' } }],
			}),
			null,
		);
		expect(view.persona).toBe('candidate');
	});

	test('both: an existing current officeholder row still names the seat held', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [{ id: 'c1', positionName: 'Mayor', isIncumbent: true, Race: { electionDate: '2099-11-05' } }],
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })],
			}),
			null,
		);
		expect(view.persona).toBe('both');
		expect(view.roleTitle).toBe('City Council');
		expect(view.secondaryRoleTitle).toBe('Candidate for Mayor');
	});

	// Regression: election-api keeps a candidacy row forever, so counting rows
	// rather than dating them kept every officeholder who had ever run reading
	// as a current candidate. Shape below is Monique Bryant's live spine — a
	// 2024 school-board race she won, and the 2025–2028 term she is serving.
	test('an officeholder whose only race already happened is not still running', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Monique Bryant',
				Candidacies: [
					{
						id: 'c1',
						positionName: 'Detroit Community School District Board',
						Race: { electionDate: '2024-11-05' },
					},
				],
				OfficeHolders: [
					makeOffice({
						isCurrent: true,
						positionName: 'Detroit Community School District Board',
						partyNames: ['Nonpartisan'],
						startAt: '2025-01-01',
						endAt: '2028-12-31',
					}),
				],
			}),
			null,
		);
		expect(view.persona).toBe('officeholder');
		expect(view.roleTitle).toBe('Detroit Community School District Board');
		// The "Candidate for …" line is what the bug report saw; it must be gone.
		expect(view.secondaryRoleTitle).toBeNull();
		// Persona drives the template: unclaimed non-partisan officeholder is E,
		// not the candidate-and-officeholder frame F.
		expect(view.state).toBe('E');
	});

	test('serving and running at once still resolves to both when the race is ahead', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Santosh Salvi',
				Candidacies: [
					{ id: 'c1', positionName: 'Nashua School Board', Race: { electionDate: '2025-11-04' } },
					{ id: 'c2', positionName: 'State House', Race: { electionDate: '2099-09-08' } },
				],
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'State Representative' })],
			}),
			null,
		);
		expect(view.persona).toBe('both');
		expect(view.secondaryRoleTitle).toBe('Candidate for State House');
	});

	test('a former officeholder whose only race is over reads as past, not running', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [{ id: 'c1', positionName: 'Mayor', Race: { electionDate: '2018-11-06' } }],
				OfficeHolders: [
					makeOffice({ isCurrent: false, officeTitle: 'Mayor', startAt: '2014-01-01', endAt: '2018-01-01' }),
				],
			}),
			null,
		);
		expect(view.persona).toBe('past');
		expect(view.roleTitle).toBe('Former Mayor');
	});

	test('an undated race counts as running — absent data is not a concluded race', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				// No Race at all: the spine could not date this run.
				Candidacies: [{ id: 'c1', positionName: 'Mayor' }],
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })],
			}),
			null,
		);
		expect(view.persona).toBe('both');
	});

	test('the hero names the current race, not whichever candidacy the API returns first', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				// The API does not order this array, so a past run can come first.
				Candidacies: [
					{ id: 'c1', positionName: 'School Board', Race: { electionDate: '2022-11-08' } },
					{ id: 'c2', positionName: 'Mayor', Race: { electionDate: '2099-11-03' } },
				],
			}),
			null,
		);
		expect(view.roleTitle).toBe('Candidate for Mayor');
		// Section headings ("About …", "Other Candidates for …") read the same name.
		expect(view.officeName).toBe('Mayor');
	});

	test('prefers a linkable race so the hero cannot name one race while the links name another', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [
					// Sooner, but with no slug the rest of the page cannot use it.
					{ id: 'c1', positionName: 'Mayor', Race: { electionDate: '2099-11-01' } },
					{ id: 'c2', positionName: 'School Board', slug: 'wy/laramie/school-board', Race: { electionDate: '2099-11-03' } },
				],
			}),
			null,
		);
		expect(view.roleTitle).toBe('Candidate for School Board');
	});

	test('a slug-less candidacy still supplies the office name and party', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Independent' }],
			}),
			null,
		);
		expect(view.roleTitle).toBe('Candidate for Mayor');
		expect(view.party).toBe('Independent');
	});

	test('an archived candidate falls back to their most recent past race', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [
					{ id: 'c1', positionName: 'School Board', Race: { electionDate: '2018-11-06' } },
					{ id: 'c2', positionName: 'Mayor', Race: { electionDate: '2022-11-08' } },
				],
			}),
			null,
		);
		expect(view.roleTitle).toBe('Candidate for Mayor');
	});

	test('both: the second hero line names the seat being sought, not a past run', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				Candidacies: [
					{ id: 'c1', positionName: 'School Board', Race: { electionDate: '2022-11-08' } },
					{ id: 'c2', positionName: 'Mayor', Race: { electionDate: '2099-11-03' } },
				],
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })],
			}),
			null,
		);
		expect(view.roleTitle).toBe('City Council');
		expect(view.secondaryRoleTitle).toBe('Candidate for Mayor');
	});

	test('past: held office before, not current and not running', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				OfficeHolders: [makeOffice({ isCurrent: false, officeTitle: 'Mayor', startAt: '2014-01-01', endAt: '2018-01-01' })],
			}),
			null,
		);
		expect(view.persona).toBe('past');
		expect(view.roleTitle).toBe('Former Mayor');
	});
});

describe('composeView claim + overlay precedence', () => {
	test('unclaimed when there is no overlay', () => {
		const view = composeView(PID, makePerson({ fullName: 'Jane Doe' }), null);
		expect(view.claimed).toBe(false);
	});

	test('claimed when an overlay is present, and overlay fields win over the spine', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', bioText: 'spine bio', headshotUrl: 'spine.png' }),
			makeOverlay({ displayName: 'Councilmember Doe', bioOverride: 'overlay bio', avatarUrl: 'overlay.png' }),
		);
		expect(view.claimed).toBe(true);
		expect(view.displayName).toBe('Councilmember Doe');
		expect(view.bio).toBe('overlay bio');
		expect(view.avatarUrl).toBe('overlay.png');
	});

	test('roleTitleOverride wins over the derived role title', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', Candidacies: [{ id: 'c1', positionName: 'Mayor' }] }),
			makeOverlay({ roleTitleOverride: 'Community Organizer' }),
		);
		expect(view.roleTitle).toBe('Community Organizer');
	});
});

describe('composeView display name casing', () => {
	test('cases an unformatted spine name without disturbing the canonical slug', () => {
		const view = composeView(PID, makePerson({ slug: 'chris-lewis', fullName: 'chris lewis' }), null);
		expect(view.displayName).toBe('Chris Lewis');
		expect(view.initials).toBe('CL');
		expect(view.canonicalSlug).toBe('chris-lewis-11111111');
	});

	test('composes first/last when the spine has no fullName', () => {
		const view = composeView(PID, makePerson({ firstName: 'ed', lastName: 'johnson' }), null);
		expect(view.displayName).toBe('Ed Johnson');
	});

	test('leaves an already-formatted spine name alone', () => {
		const view = composeView(PID, makePerson({ fullName: 'Blaine K. Bowman' }), null);
		expect(view.displayName).toBe('Blaine K. Bowman');
	});

	// An owner who types their name in lowercase means it; only the spine's
	// lowercase is the unformatted-data signature.
	test('never re-cases an owner-authored displayName', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'bell hooks' }),
			makeOverlay({ displayName: 'bell hooks' }),
		);
		expect(view.displayName).toBe('bell hooks');
	});
});

describe('isThinProfile', () => {
	// The shape behind the 1,792 GSC flagged: a name, a state, and nothing else.
	const thinPerson = makePerson({ fullName: 'chris lewis', state: 'VA' });

	test('an unclaimed profile with no office and no content is thin', () => {
		const view = composeView(PID, thinPerson, null);
		expect(view.roleTitle).toBe('Candidate');
		expect(isThinProfile(view)).toBe(true);
	});

	test('a candidacy that names a position is enough to differentiate', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'chris lewis', Candidacies: [{ id: 'c1', positionName: 'Mayor' }] }),
			null,
		);
		expect(isThinProfile(view)).toBe(false);
	});

	test('an office term is enough to differentiate', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'chris lewis',
				OfficeHolders: [makeOffice({ isCurrent: true, officeTitle: 'City Council' })],
			}),
			null,
		);
		expect(isThinProfile(view)).toBe(false);
	});

	test('a candidacy with a null position name does not differentiate', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'chris lewis', Candidacies: [{ id: 'c1', positionName: null }] }),
			null,
		);
		expect(isThinProfile(view)).toBe(true);
	});

	// The dbt mart wraps the BallotReady office columns in nullif(x, '') because
	// "the S3 feed uses '' (not null) for absent values" — but only some of them.
	// m_election_api__office_holder.sql does it for office_title and skips
	// position_name, so '' is a value this feed genuinely sends, and under
	// `officeName ?? positionId` that '' is the answer: the positionId behind it
	// is never consulted and a profile whose race resolved gets withheld.
	test('an empty-string position name does not mask a resolved position', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'chris lewis', Candidacies: [{ id: 'c1', positionName: '' }] }),
			null,
			{ positionId: 'pos-1' },
		);

		expect(view.officeName).toBe('');
		expect(isThinProfile(view)).toBe(false);
	});

	// Same feed, same reason, one field over: m_election_api__person.sql nullif()s
	// the social URLs beside it but not bio_text, so a blank bio has to read as
	// the absence it is rather than as content that keeps the page in the index.
	test('a whitespace-only spine bio is not content', () => {
		const view = composeView(PID, makePerson({ fullName: 'chris lewis', bioText: '   ' }), null);

		expect(isThinProfile(view)).toBe(true);
	});

	/**
	 * The sitemap builder derives the same signal from the candidacy and
	 * officeholder sweeps, so it drops any URL those feeds name no office for. If
	 * this predicate could withhold a page those feeds DO name, the sitemap would
	 * advertise a URL that renders noindex — trading the current GSC report for
	 * "Submitted URL marked noindex". These pin the link that prevents it, which
	 * is `recentExperience` rather than `officeName`: the sweeps see every row,
	 * while the view names only the row primaryCandidacy/pickCurrentOffice chose.
	 */
	describe('anything the civics feeds name keeps the page indexable', () => {
		test('a named candidacy the view did not choose', () => {
			const view = composeView(
				PID,
				makePerson({
					fullName: 'chris lewis',
					// primaryCandidacy prefers a slugged row, so it picks the unnamed
					// one; the sitemap's sweep sees both.
					Candidacies: [
						{ id: 'c1', slug: 'unnamed-race', positionName: null },
						{ id: 'c2', positionName: 'Mayor' },
					],
				}),
				null,
			);

			expect(view.officeName).toBeNull();
			expect(isThinProfile(view)).toBe(false);
		});

		// #227 stopped a concluded race from making someone a current candidate,
		// which is a persona change only — the race still names the seat. Worth
		// pinning because a page whose only civics row is in the past is exactly
		// the shape that looks discardable, and it is a legitimate voter-guide
		// page carrying a real office, an election date and a disclaimer.
		test('a concluded race that still names the seat', () => {
			const view = composeView(
				PID,
				makePerson({
					fullName: 'chris lewis',
					Candidacies: [
						{ id: 'c1', positionName: 'Mayor', Race: { electionDate: '2020-11-03' } },
					],
				}),
				null,
			);

			expect(view.persona).toBe('candidate');
			expect(isThinProfile(view)).toBe(false);
		});

		test('an office term the view could not title', () => {
			const view = composeView(
				PID,
				makePerson({ fullName: 'chris lewis', OfficeHolders: [makeOffice({ isCurrent: true })] }),
				null,
			);

			expect(view.officeName).toBeNull();
			expect(isThinProfile(view)).toBe(false);
		});
	});

	describe('any single signal keeps the page indexable', () => {
		test('a spine bio', () => {
			expect(isThinProfile(composeView(PID, makePerson({ ...thinPerson, bioText: 'A bio.' }), null))).toBe(false);
		});

		test('a headshot', () => {
			expect(
				isThinProfile(composeView(PID, makePerson({ ...thinPerson, headshotUrl: 'p.png' }), null)),
			).toBe(false);
		});

		test('an outbound link', () => {
			expect(
				isThinProfile(
					composeView(PID, makePerson({ ...thinPerson, websiteUrl: 'https://x.example' }), null),
				),
			).toBe(false);
		});

		// Instagram is the one link in election-api's `urls[]` block that
		// buildLinks did not fall back to the spine for, so a person whose only
		// public link was an Instagram reached this predicate looking contentless.
		// Asserting the link too, not just the verdict: the verdict alone would
		// still pass if the URL were counted but never rendered.
		test('an Instagram on the spine, which the link rail used to drop', () => {
			const view = composeView(
				PID,
				makePerson({ ...thinPerson, instagramUrl: 'https://instagram.com/chris' }),
				null,
			);

			expect(view.links.map((l) => l.kind)).toEqual(['instagram']);
			expect(isThinProfile(view)).toBe(false);
		});
	});

	// An owner asked for this page; the claimed population is far too small to
	// drive clustering, so it is never withheld from the index.
	test('a claimed profile is never thin, even with nothing else on it', () => {
		const view = composeView(PID, thinPerson, makeOverlay({}));
		expect(view.claimed).toBe(true);
		expect(isThinProfile(view)).toBe(false);
	});

	// Removal already sets noindex on its own; both rules agreeing here means the
	// K/L pages cannot be re-indexed by one rule while the other suppresses them.
	test('a removed profile stripped back to the bare spine is thin', () => {
		const view = composeView(PID, thinPerson, makeOverlay({ bioOverride: 'gone' }), { removed: true });
		expect(view.removed).toBe(true);
		expect(isThinProfile(view)).toBe(true);
	});
});

describe('composeView issues, links, labels', () => {
	test('keeps only visible issues that have a title, preserving order', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe' }),
			makeOverlay({
				issues: [
					{ issueId: 'i1', title: 'Housing', description: 'More homes', visible: true, status: 'IN_PROGRESS', transparency: 'Verified', sortOrder: 0 },
					{ issueId: 'i2', title: 'Hidden', description: null, visible: false, status: null, transparency: null, sortOrder: 1 },
					{ issueId: 'i3', title: null, description: null, visible: true, status: null, transparency: null, sortOrder: 2 },
				],
			}),
		);
		expect(view.issues.map((i) => i.id)).toEqual(['i1']);
		expect(view.issues[0]?.status).toBe('IN_PROGRESS');
		expect(view.issues[0]?.transparency).toBe('Verified');
	});

	test('builds contact links from the overlay public fields (mailto/tel)', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe' }),
			makeOverlay({ publicEmail: 'jane@example.com', publicPhone: '555-1234', websiteUrl: 'https://jane.example' }),
		);
		const byKind = Object.fromEntries(view.links.map((l) => [l.kind, l.href]));
		expect(byKind['email']).toBe('mailto:jane@example.com');
		expect(byKind['phone']).toBe('tel:555-1234');
		expect(byKind['website']).toBe('https://jane.example');
	});

	test('office contact overrides surface as their own links', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe' }),
			makeOverlay({
				officePhone: '555-0199',
				governmentWebsiteUrl: 'https://springfield.gov/council/rivera',
			}),
		);
		const byKind = Object.fromEntries(view.links.map((l) => [l.kind, l.href]));
		// The official .gov site is a distinct link from the personal website.
		expect(byKind['government']).toBe('https://springfield.gov/council/rivera');
		// officePhone falls in behind publicPhone (absent here) as the tel: source.
		expect(byKind['phone']).toBe('tel:555-0199');
	});

	test('formats term label, district and state from the current office', () => {
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Jane Doe',
				state: 'CA',
				OfficeHolders: [
					makeOffice({ isCurrent: true, officeTitle: 'City Council', startAt: '2022-01-01', endAt: '2026-01-01', subAreaValue: 'Ward 3', state: 'CA' }),
				],
			}),
			null,
		);
		expect(view.termLabel).toBe('2022 – 2026');
		expect(view.districtLabel).toBe('Ward 3');
		expect(view.stateLabel).toBe('CA');
	});

	test('a spelled-out state becomes the code the routes and schema.org expect', () => {
		// The mart sends `Minnesota` rather than `MN` for rows it created from a
		// gp-api account instead of from BallotReady — 24,619 of them. stateLabel
		// fills schema.org `addressRegion` and mirrors the breadcrumb, both of
		// which are codes, so the full name has to be resolved here and not
		// passed through.
		const view = composeView(PID, makePerson({ fullName: 'DeVelle Jackson', state: 'Minnesota' }), null);
		expect(view.stateLabel).toBe('MN');
	});

	test('a state that maps to no code is dropped rather than passed through', () => {
		const view = composeView(PID, makePerson({ fullName: 'Ana Ruiz', state: 'Puerto Rico' }), null);
		expect(view.stateLabel).toBeNull();
	});

	test('canonicalSlug uses the spine base slug + id8 suffix, not the overlay display name', () => {
		const view = composeView(
			PID,
			makePerson({ slug: 'jane-doe-11111111', fullName: 'Jane Doe' }),
			makeOverlay({ displayName: 'Councilmember Doe' }),
		);
		// election-api mints Person.slug with the 8-hex id suffix already on it, so
		// the canonical is that slug verbatim. Fixturing an unsuffixed base here is
		// what let the doubled-suffix bug (`jane-doe-11111111-11111111`) reach prod:
		// the assertion held either way.
		expect(view.canonicalSlug).toBe('jane-doe-11111111');
		expect(view.initials).toBe('CD');
	});

	test('canonicalSlug falls back to a derived base + id8 when the spine is absent', () => {
		const view = composeView(PID, null, makeOverlay({ displayName: 'Councilmember Doe' }));
		expect(view.canonicalSlug).toBe('councilmember-doe-11111111');
	});

	test('falls back to a generic name when neither spine nor overlay names exist', () => {
		const view = composeView(PID, null, null);
		expect(view.displayName).toBe('Public Official');
		expect(view.claimed).toBe(false);
		// No civics rows and no candidacy reads as a candidate by default.
		expect(view.persona).toBe('candidate');
	});
});

describe('classifyParty', () => {
	test('recognizes Republican / Democrat variants', () => {
		expect(classifyParty('Republican')).toBe('republican');
		expect(classifyParty('GOP')).toBe('republican');
		expect(classifyParty('R')).toBe('republican');
		expect(classifyParty('Democratic')).toBe('democrat');
		expect(classifyParty('Dem')).toBe('democrat');
		expect(classifyParty('D')).toBe('democrat');
	});

	test('recognizes independent / nonpartisan as independent', () => {
		expect(classifyParty('Independent')).toBe('independent');
		expect(classifyParty('Nonpartisan')).toBe('independent');
		expect(classifyParty('Unaffiliated')).toBe('independent');
	});

	test('unknown non-empty strings fall to "other"; empty is null', () => {
		expect(classifyParty('Green Party')).toBe('other');
		expect(classifyParty('')).toBeNull();
		expect(classifyParty(null)).toBeNull();
	});

	test('isMajorParty is true only for R/D', () => {
		expect(isMajorParty('republican')).toBe(true);
		expect(isMajorParty('democrat')).toBe(true);
		expect(isMajorParty('independent')).toBe(false);
		expect(isMajorParty('other')).toBe(false);
		expect(isMajorParty(null)).toBe(false);
	});
});

describe('orderPartyNames', () => {
	test('sorts a major-party line first, whatever order it arrives in', () => {
		expect(orderPartyNames(['Working Families', 'Democratic'])).toEqual(['Democratic', 'Working Families']);
		expect(orderPartyNames(['Conservative', 'Republican'])).toEqual(['Republican', 'Conservative']);
	});

	test('leaves a list with no major party in the order received', () => {
		expect(orderPartyNames(['Working Families', 'Independent'])).toEqual(['Working Families', 'Independent']);
	});

	test('drops blanks and dedupes case-insensitively', () => {
		expect(orderPartyNames(['Independent', null, ' ', 'independent', undefined])).toEqual(['Independent']);
	});
});

// New York's fusion voting nominates one person on several party lines at once.
// The feed's order is arbitrary, so neither the label nor the eligibility check
// may read `partyNames[0]` (Chuck Schumer arrives Working Families first).
describe('fusion voting: multiple party lines', () => {
	const fusionOffice = (partyNames: string[]) =>
		makeOffice({ positionName: 'U.S. Senate', isCurrent: true, partyNames });

	test('the label lists every party, major first', () => {
		const view = composeView(PID, makePerson({ OfficeHolders: [fusionOffice(['Working Families', 'Democratic'])] }), null);
		expect(view.party).toBe('Democratic, Working Families');
	});

	test('a major line anywhere in the list disqualifies, not just at [0]', () => {
		const view = composeView(PID, makePerson({ OfficeHolders: [fusionOffice(['Working Families', 'Democratic'])] }), null);
		expect([view.partyClass, view.majorParty, view.pledgeIneligible, view.state, view.empowered]).toEqual([
			'democrat',
			true,
			true,
			'J',
			false,
		]);
	});

	test('list order does not change the outcome', () => {
		const reversed = composeView(PID, makePerson({ OfficeHolders: [fusionOffice(['Democratic', 'Working Families'])] }), null);
		expect([reversed.party, reversed.majorParty, reversed.state]).toEqual(['Democratic, Working Families', true, 'J']);
	});

	test('a genuine minor-party-only list keeps the empowerment framing', () => {
		const view = composeView(PID, makePerson({ OfficeHolders: [fusionOffice(['Working Families', 'Independent'])] }), null);
		expect([view.party, view.majorParty, view.pledgeIneligible, view.empowered]).toEqual([
			'Working Families, Independent',
			false,
			false,
			true,
		]);
	});

	test('a major line on the current candidacy disqualifies an officeholder labelled otherwise', () => {
		const person = makePerson({
			OfficeHolders: [fusionOffice(['Working Families'])],
			Candidacies: [{ id: 'c1', positionName: 'Governor', party: 'Democratic' }],
		});
		const view = composeView(PID, person, null);
		expect([view.party, view.majorParty, view.pledgeIneligible]).toEqual(['Working Families', true, true]);
	});
});

describe('pledge eligibility is decided before the pledge flag', () => {
	test('a fusion Democrat flagged pledged in the CRM is published as ineligible, not pledged', () => {
		const person = makePerson({
			isPledged: true,
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Working Families', 'Democratic'] })],
		});
		const view = composeView(PID, person, null);
		expect([view.pledged, view.pledgeIneligible]).toEqual([false, true]);
	});

	test('Confirmed Candidate = Partisan Candidate disqualifies even a nonpartisan label', () => {
		const person = makePerson({
			isPledged: true,
			confirmedCandidate: 'Partisan Candidate',
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Independent'] })],
		});
		const view = composeView(PID, person, null);
		// Party alone still drives the state letter / empowerment; only the pledge
		// claim is withdrawn.
		expect([view.pledged, view.pledgeIneligible, view.majorParty]).toEqual([false, true, false]);
	});

	test('Pledge Status alone is not enough once Confirmed Candidate is present', () => {
		const base = { isPledged: true, OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Independent'] })] };
		// 'Yes' is the stored value the CRM displays as "Running".
		expect(composeView(PID, makePerson({ ...base, confirmedCandidate: 'Yes' }), null).pledged).toBe(true);
		expect(composeView(PID, makePerson({ ...base, confirmedCandidate: 'No' }), null).pledged).toBe(false);
		expect(composeView(PID, makePerson({ ...base, confirmedCandidate: 'Write In' }), null).pledged).toBe(false);
		expect(composeView(PID, makePerson({ ...base, confirmedCandidate: "Can't Determine" }), null).pledged).toBe(false);
	});

	test('an absent Confirmed Candidate leaves the pledge as it is today', () => {
		const person = makePerson({
			isPledged: true,
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Independent'] })],
		});
		expect(composeView(PID, person, null).pledged).toBe(true);
	});

	test('related-person cards apply the same Confirmed Candidate gate', () => {
		const OTHER = '22222222-2222-2222-2222-222222222222';
		const office = makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Independent'] });
		const pledged = (confirmedCandidate?: string) =>
			buildNearbyOfficialCards(
				[office],
				new Map([[OTHER, makePerson({ id: OTHER, fullName: 'Ada Lee', isPledged: true, confirmedCandidate })]]),
				PID,
				NO_REMOVALS,
			)[0]?.isPledged;

		expect(pledged('Yes')).toBe(true);
		expect(pledged('Partisan Candidate')).toBe(false);
		expect(pledged(undefined)).toBe(true);
	});
});

describe('resolveProfileState', () => {
	const personas: PersonPersona[] = ['candidate', 'officeholder', 'both', 'past'];

	test('claimed personas map to A/B/C/G', () => {
		const expected = { candidate: 'A', officeholder: 'B', both: 'C', past: 'G' } as const;
		for (const persona of personas) {
			expect(resolveProfileState(persona, { claimed: true, removed: false, partyClass: null })).toBe(
				expected[persona],
			);
		}
	});

	test('unclaimed non-partisan personas map to D/E/F/H', () => {
		const expected = { candidate: 'D', officeholder: 'E', both: 'F', past: 'H' } as const;
		for (const persona of personas) {
			expect(
				resolveProfileState(persona, { claimed: false, removed: false, partyClass: 'independent' }),
			).toBe(expected[persona]);
		}
	});

	test('unclaimed major-party maps to I (running) / J (office)', () => {
		expect(resolveProfileState('candidate', { claimed: false, removed: false, partyClass: 'republican' })).toBe('I');
		expect(resolveProfileState('both', { claimed: false, removed: false, partyClass: 'democrat' })).toBe('I');
		expect(resolveProfileState('officeholder', { claimed: false, removed: false, partyClass: 'republican' })).toBe('J');
		expect(resolveProfileState('past', { claimed: false, removed: false, partyClass: 'democrat' })).toBe('J');
	});

	test('removal maps to K (running) / L (office) and outranks partisan', () => {
		expect(resolveProfileState('candidate', { claimed: false, removed: true, partyClass: 'republican' })).toBe('K');
		expect(resolveProfileState('officeholder', { claimed: false, removed: true, partyClass: 'democrat' })).toBe('L');
		expect(resolveProfileState('past', { claimed: false, removed: true, partyClass: null })).toBe('L');
	});

	test('claimed outranks removal/partisan (claim precedence)', () => {
		expect(resolveProfileState('candidate', { claimed: true, removed: true, partyClass: 'republican' })).toBe('A');
	});
});

describe('composeView state + empowerment gating', () => {
	test('unclaimed major-party candidate resolves to state I and is not empowered', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Republican' }] }),
			null,
		);
		expect(view.state).toBe('I');
		expect(view.majorParty).toBe(true);
		expect(view.empowered).toBe(false);
	});

	test('unclaimed independent candidate resolves to state D and is empowered', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Independent' }] }),
			null,
		);
		expect(view.state).toBe('D');
		expect(view.empowered).toBe(true);
	});

	test('pledged spine flag surfaces on the view, and survives removal', () => {
		const pledged = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', isPledged: true, Candidacies: [{ id: 'c1', positionName: 'Mayor' }] }),
			null,
		);
		expect(pledged.pledged).toBe(true);

		// A removed profile (K/L) states the same pledge fact it would otherwise
		// (Emily, 2026-10-06); removal strips the authored content and the photo,
		// not the flag. It used to be cleared here.
		const removed = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', isPledged: true, Candidacies: [{ id: 'c1', positionName: 'Mayor' }] }),
			null,
			{ removed: true },
		);
		expect(removed.pledged).toBe(true);
	});

	test('removal strips authored content and photo (state K/L)', () => {
		const view = composeView(
			PID,
			makePerson({ fullName: 'Jane Doe', headshotUrl: 'spine.png', Candidacies: [{ id: 'c1', positionName: 'Mayor' }] }),
			null,
			{ removed: true },
		);
		expect(view.state).toBe('K');
		expect(view.removed).toBe(true);
		expect(view.empowered).toBe(false);
		expect(view.avatarUrl).toBeNull();
		expect(view.bio).toBeNull();
		expect(view.issues).toEqual([]);
	});
});

describe('buildBreadcrumbTrail', () => {
	test('degrades to Elections > State > Name without a race slug', async () => {
		const trail = buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: 'CA',
			raceSlug: null,
			positionLevel: null,
			positionName: null,
		});
		expect(trail.map((c) => c.label)).toEqual(['Elections', 'California', 'Jane Doe']);
		expect(trail[0]?.href).toBe('/elections');
	});

	test('degrades to Elections > Name when neither race slug nor state is known', async () => {
		const trail = buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: null,
			raceSlug: null,
			positionLevel: null,
			positionName: null,
		});
		expect(trail.map((c) => c.label)).toEqual(['Elections', 'Jane Doe']);
	});

	test('builds Elections > State > ... > Position > Name from a race slug', async () => {
		const trail = buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: 'CA',
			raceSlug: 'ca/los-angeles-county/mayor',
			positionLevel: 'COUNTY',
			positionName: 'Mayor',
		});
		const labels = trail.map((c) => c.label);
		expect(labels[0]).toBe('Elections');
		expect(labels[1]).toBe('California');
		expect(labels).toContain('Mayor');
		expect(labels[labels.length - 1]).toBe('Jane Doe');
	});
});

describe('districtTag', () => {
	test('joins the sub-area pair, and stands each half on its own', () => {
		expect(districtTag('District', '5')).toBe('District 5');
		expect(districtTag('Ward', '3')).toBe('Ward 3');
		expect(districtTag('At-Large', null)).toBe('At-Large');
		expect(districtTag(null, '7')).toBe('7');
		expect(districtTag(' ', '')).toBeNull();
		expect(districtTag(undefined, undefined)).toBeNull();
	});

	test('a nearby official is tagged with their own seat; other candidates with the race\u2019s', () => {
		const OTHER = '22222222-2222-2222-2222-222222222222';
		const [nearby] = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', subAreaName: 'Ward', subAreaValue: '3' })],
			new Map(),
			PID,
			NO_REMOVALS,
		);
		expect(nearby?.tag).toBe('Ward 3');
		// Each card reads its OWN race row: two candidates under one shared slug can sit in different districts.
		const race = (value: string) => ({ brHashId: `br-${value}`, slug: 'mi/state-senator', subAreaName: 'District', subAreaValue: value });
		const others = buildOtherCandidateCards(
			[
				{ id: 'c1', personId: OTHER, firstName: 'Ada', lastName: 'Lee', Race: race('21') },
				{ id: 'c2', personId: '33333333-3333-3333-3333-333333333333', firstName: 'Bo', lastName: 'Ray', Race: race('29') },
			],
			new Map(),
			PID,
			NO_REMOVALS,
		);
		expect(others.map(c => c.tag)).toEqual(['District 21', 'District 29']);
		expect(others.map(c => c.majorParty)).toEqual([false, false]);
		expect(nearby?.majorParty).toBe(false);
		expect(
			buildOtherCandidateCards([{ id: 'c3', personId: OTHER, firstName: 'Cy', lastName: 'Dem', party: 'Democratic' }], new Map(), PID, NO_REMOVALS)[0]
				?.majorParty,
		).toBe(true);
		expect(
			buildNearbyOfficialCards([makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Working Families', 'Democratic'] })], new Map(), PID, NO_REMOVALS)[0]
				?.majorParty,
		).toBe(true);
		expect(buildOtherCandidateCards([{ id: 'c1', personId: OTHER, firstName: 'Ada', lastName: 'Lee' }], new Map(), PID, NO_REMOVALS)[0]?.tag).toBeNull();
	});
});

describe('buildOtherCandidateCards reads every ballot line', () => {
	const OTHER = '22222222-2222-2222-2222-222222222222';
	const personsById = (person: PersonItem) => new Map([[person.id.toLowerCase(), person]]);

	// Fusion voting lists one person on several lines, one feed row each. They
	// fold into one card that labels like the profile (major party first) and
	// cannot be marked pledged off the minor line alone.
	test('one person on two lines is one card, labelled major party first and not pledged', () => {
		const cards = buildOtherCandidateCards(
			[
				{ id: 'c1', personId: OTHER, firstName: 'Zohran', lastName: 'Mamdani', party: 'Working Families Party' },
				{ id: 'c2', personId: OTHER, firstName: 'Zohran', lastName: 'Mamdani', party: 'Democratic' },
			],
			personsById(makePerson({ id: OTHER, fullName: 'Zohran Mamdani', isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards).toHaveLength(1);
		expect(cards[0]).toMatchObject({ subtitle: 'Democratic, Working Families Party', majorParty: true, isPledged: false });
	});

	// The row says one thing and the person's own record another: the record
	// wins, for the mark and for the label, as it does on the person's own page.
	test('a minor-line row is labelled and gated off the person\u2019s office when it carries a major line', () => {
		const cards = buildOtherCandidateCards(
			[{ id: 'c1', personId: OTHER, firstName: 'Zohran', lastName: 'Mamdani', party: 'Working Families Party' }],
			personsById(
				makePerson({
					id: OTHER,
					fullName: 'Zohran Mamdani',
					isPledged: true,
					OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Working Families Party', 'Democratic'] })],
				}),
			),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
		expect(cards.map((c) => c.subtitle)).toEqual(['Democratic, Working Families Party']);
		expect(cards.map((c) => c.majorParty)).toEqual([true]);
	});

	test('a pledged person on a minor line with no major line anywhere keeps the mark', () => {
		const cards = buildOtherCandidateCards(
			[{ id: 'c1', personId: OTHER, firstName: 'Jim', lastName: 'Walden', party: 'Integrity' }],
			personsById(
				makePerson({
					id: OTHER,
					fullName: 'Jim Walden',
					isPledged: true,
					Candidacies: [{ id: 'c1', positionName: 'New York City Mayor', party: 'Integrity' }],
				}),
			),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([true]);
	});
});

/**
 * One party rule for the hero and every card that links to it. Bruce Blakeman's
 * card on Andrew Cuomo's page said "Vote Affordable", the one ballot line on
 * the candidacy row, while his own profile said "Republican, Conservative
 * Party" off his office (Emily, 2026-10-09).
 */
describe('personPartyNames', () => {
	test('the office the person holds leads, major party first', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Conservative Party', 'Republican'] })],
			Candidacies: [{ id: 'c1', positionName: 'Governor', party: 'Vote Affordable' }],
		});
		expect(personPartyNames(person)).toEqual(['Republican', 'Conservative Party']);
	});

	test('a last-held office still describes the person when no current one does', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ isCurrent: false, startAt: '2019-01-01', partyNames: ['Democratic'] })],
			Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Fight and Deliver' }],
		});
		expect(personPartyNames(person)).toEqual(['Democratic']);
	});

	test('with no office, the current or latest run names the party', () => {
		const person = makePerson({ Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Integrity' }] });
		expect(personPartyNames(person)).toEqual(['Integrity']);
	});

	test('an office with no party lines falls through to the run', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: [] })],
			Candidacies: [{ id: 'c1', positionName: 'Mayor', party: 'Independent' }],
		});
		expect(personPartyNames(person)).toEqual(['Independent']);
	});

	test('nothing on record, nothing to say', () => {
		expect(personPartyNames(makePerson())).toEqual([]);
		expect(personPartyNames(null)).toEqual([]);
		expect(personPartyNames(undefined)).toEqual([]);
	});

	test('the hero label is this rule, joined with commas', () => {
		const person = makePerson({
			OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Conservative Party', 'Republican'] })],
			Candidacies: [{ id: 'c1', positionName: 'Governor', party: 'Vote Affordable' }],
		});
		const view = composeView(PID, person, null);
		expect(view.party).toBe(personPartyNames(person).join(', '));
		expect(view.party).toBe('Republican, Conservative Party');
	});
});

describe('a related candidate card is labelled the way its own profile is', () => {
	const OTHER = '22222222-2222-2222-2222-222222222222';
	const personsById = (person: PersonItem) => new Map([[person.id.toLowerCase(), person]]);
	const blakemanRow = (): CandidacyItem => ({ id: 'c1', personId: OTHER, firstName: 'Bruce', lastName: 'Blakeman', party: 'Vote Affordable' });

	test('the office on the record outranks the ballot line on the row', () => {
		const cards = buildOtherCandidateCards(
			[blakemanRow()],
			personsById(
				makePerson({
					id: OTHER,
					fullName: 'Bruce Blakeman',
					OfficeHolders: [makeOffice({ isCurrent: true, partyNames: ['Republican', 'Conservative Party'] })],
				}),
			),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => [c.subtitle, c.majorParty])).toEqual([['Republican, Conservative Party', true]]);
	});

	test('the record\u2019s run outranks the row too, so the card matches a candidate-only profile', () => {
		const cards = buildOtherCandidateCards(
			[{ id: 'c1', personId: OTHER, firstName: 'Kathy', lastName: 'Hochul', party: 'Working Families Party' }],
			personsById(makePerson({ id: OTHER, fullName: 'Kathy Hochul', Candidacies: [{ id: 'c1', positionName: 'Governor', party: 'Democratic' }] })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.subtitle)).toEqual(['Democratic']);
	});

	test('a record that names no party leaves the row\u2019s line in place', () => {
		const cards = buildOtherCandidateCards([blakemanRow()], personsById(makePerson({ id: OTHER, fullName: 'Bruce Blakeman' })), PID, NO_REMOVALS);
		expect(cards.map((c) => c.subtitle)).toEqual(['Vote Affordable']);
	});

	test('no record at all, the row is all there is', () => {
		const cards = buildOtherCandidateCards([blakemanRow()], new Map(), PID, NO_REMOVALS);
		expect(cards.map((c) => c.subtitle)).toEqual(['Vote Affordable']);
	});

	// A major line on the row still gates even when the record leads with a minor one.
	test('a major line on the row keeps disqualifying, whatever the record says', () => {
		const cards = buildOtherCandidateCards(
			[{ id: 'c1', personId: OTHER, firstName: 'Ada', lastName: 'Lee', party: 'Democratic' }],
			personsById(makePerson({ id: OTHER, fullName: 'Ada Lee', isPledged: true, Candidacies: [{ id: 'c9', positionName: 'Council', party: 'Working Families' }] })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => [c.subtitle, c.majorParty, c.isPledged])).toEqual([['Working Families', true, false]]);
	});
});

describe('buildNearbyOfficialCards', () => {
	const OTHER = '22222222-2222-2222-2222-222222222222';
	const personsById = (person: PersonItem) => new Map([[OTHER.toLowerCase(), person]]);

	test('takes the spine fullName, re-cased', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'city council member' })],
			personsById(makePerson({ id: OTHER, fullName: 'chris lewis' })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.name)).toEqual(['Chris Lewis']);
	});

	test('falls through to first + last when fullName is absent', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER })],
			personsById(makePerson({ id: OTHER, firstName: 'chris', lastName: 'lewis' })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.name)).toEqual(['Chris Lewis']);
	});

	// Rows with no linked person still render a card, labelled by the office. The
	// title comes from the same spine as the names and arrives uncased too.
	test('falls through to the office title, cased', () => {
		const cards = buildNearbyOfficialCards([makeOffice({ isCurrent: true, officeTitle: 'city council member' })], new Map(), PID, NO_REMOVALS);
		expect(cards.map((c) => c.name)).toEqual(['City Council Member']);
	});

	test('skips a row with no name and no office title', () => {
		expect(buildNearbyOfficialCards([makeOffice({ isCurrent: true })], new Map(), PID, NO_REMOVALS)).toEqual([]);
	});

	test('excludes the subject of the profile', () => {
		expect(buildNearbyOfficialCards([makeOffice({ isCurrent: true, personId: PID, officeTitle: 'mayor' })], new Map(), PID, NO_REMOVALS)).toEqual([]);
	});

	// The pledge flag was already in memory here — `loadNearbyOfficials` resolves
	// the same persons for their names — and the builder simply never read it.
	test('carries the spine pledge flag through', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Independent'] })],
			personsById(makePerson({ id: OTHER, fullName: 'chris lewis', isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([true]);
	});

	test('is not pledged when the spine says nothing', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Independent'] })],
			personsById(makePerson({ id: OTHER, fullName: 'chris lewis' })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	// A row with no linked person still renders a card, labelled by its office.
	// There is no one to have pledged, so it must not claim anyone did.
	test('is not pledged when there is no person to look up', () => {
		const cards = buildNearbyOfficialCards([makeOffice({ isCurrent: true, officeTitle: 'city council member' })], new Map(), PID, NO_REMOVALS);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	// Same precedence as the hero: party decides eligibility, so a stale flag from
	// a past run under another party cannot make the card contradict the profile
	// it links to.
	test('a major-party official is not pledged even when the flag says so', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Democratic'] })],
			personsById(makePerson({ id: OTHER, fullName: 'chris lewis', isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	// An officeholder row carries no party at all far more often than it carries a
	// wrong one. Unknown has to read as "do not assert", or the card claims a
	// pledge for someone whose own profile may call them ineligible.
	test('an unknown party is not enough to claim the pledge', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: [] })],
			personsById(makePerson({ id: OTHER, fullName: 'chris lewis', isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	// The hero would read the major-party candidacy and call them ineligible, so
	// an Independent office row on its own must not outvote it.
	test('a major-party signal elsewhere on the person disqualifies', () => {
		const cards = buildNearbyOfficialCards(
			[makeOffice({ isCurrent: true, personId: OTHER, officeTitle: 'mayor', partyNames: ['Independent'] })],
			personsById(
				makePerson({
					id: OTHER,
					fullName: 'chris lewis',
					isPledged: true,
					Candidacies: [{ id: 'c1', party: 'Republican' }],
				}),
			),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});
});

describe('buildOtherCandidateCards', () => {
	const OTHER = '33333333-3333-3333-3333-333333333333';
	const candidacy = (c: Partial<CandidacyItem> = {}): CandidacyItem => ({
		id: 'c1',
		personId: OTHER,
		firstName: 'chris',
		lastName: 'lewis',
		party: 'Independent',
		...c,
	});
	const personsById = (person: PersonItem) => new Map([[OTHER.toLowerCase(), person]]);

	// The candidacy feed carries no pledge field, so the flag can only arrive via
	// the batched person lookup `loadOtherCandidates` adds.
	test('carries the pledge flag from the resolved person', () => {
		const cards = buildOtherCandidateCards(
			[candidacy()],
			personsById(makePerson({ id: OTHER, isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([true]);
	});

	test('is not pledged when the person lookup found nothing', () => {
		const cards = buildOtherCandidateCards([candidacy()], new Map(), PID, NO_REMOVALS);
		expect(cards).toHaveLength(1);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	test('a major-party candidate is not pledged even when the flag says so', () => {
		const cards = buildOtherCandidateCards(
			[candidacy({ party: 'Republican' })],
			personsById(makePerson({ id: OTHER, isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	test('an unknown party is not enough to claim the pledge', () => {
		const cards = buildOtherCandidateCards(
			[candidacy({ party: undefined })],
			personsById(makePerson({ id: OTHER, isPledged: true })),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	// The hero resolves party office-first, so a partisan office outranks this
	// Independent race. The card sees the office only when the batched person
	// payload carries it — when it does, it must not contradict the profile.
	test('a major-party office on the person disqualifies an Independent run', () => {
		const cards = buildOtherCandidateCards(
			[candidacy({ party: 'Independent' })],
			personsById(
				makePerson({
					id: OTHER,
					isPledged: true,
					OfficeHolders: [makeOffice({ partyNames: ['Democratic'] })],
				}),
			),
			PID,
			NO_REMOVALS,
		);
		expect(cards.map((c) => c.isPledged)).toEqual([false]);
	});

	test('excludes the subject of the profile', () => {
		expect(buildOtherCandidateCards([candidacy({ personId: PID })], new Map(), PID, NO_REMOVALS)).toEqual([]);
	});
});

describe('removed people never keep a card photo', () => {
	const SUBJECT = '11111111-1111-1111-1111-111111111111';
	const REMOVED = '44444444-4444-4444-4444-444444444444';

	const removedCandidacy = (): CandidacyItem => ({
		id: 'c1',
		personId: REMOVED,
		firstName: 'chris',
		lastName: 'lewis',
		party: 'Independent',
		image: 'https://assets.civicengine.com/uploads/candidate/headshot/1/1.jpg',
	});

	test('drops the candidacy photo for a removed person, keeping the card', () => {
		const cards = buildOtherCandidateCards([removedCandidacy()], new Map(), SUBJECT, new Set([REMOVED.toLowerCase()]));
		expect(cards).toHaveLength(1);
		expect(cards[0]?.avatarUrl).toBeNull();
		expect(cards[0]?.name).toBe('Chris Lewis');
	});

	test('keeps the photo for someone who was not removed', () => {
		const cards = buildOtherCandidateCards([removedCandidacy()], new Map(), SUBJECT, new Set(['99999999-9999-9999-9999-999999999999']));
		expect(cards[0]?.avatarUrl).toBe('https://assets.civicengine.com/uploads/candidate/headshot/1/1.jpg');
	});

	test('matches the removal set case-insensitively', () => {
		const cards = buildOtherCandidateCards([removedCandidacy()], new Map(), SUBJECT, new Set([REMOVED.toUpperCase().toLowerCase()]));
		expect(cards[0]?.avatarUrl).toBeNull();
	});

	test('drops every card photo when the removal feed could not be read', () => {
		const cards = buildOtherCandidateCards([removedCandidacy()], new Map(), SUBJECT, null);
		expect(cards[0]?.avatarUrl).toBeNull();
	});

	test('drops a removed officeholder photo on Nearby Officials too', () => {
		const officeholder = makeOffice({ isCurrent: true, personId: REMOVED, officeTitle: 'mayor' });
		const persons = new Map([[REMOVED.toLowerCase(), makePerson({ id: REMOVED, fullName: 'chris lewis', headshotUrl: 'https://cdn.example.org/x.jpg' })]]);
		const cards = buildNearbyOfficialCards([officeholder], persons, SUBJECT, new Set([REMOVED.toLowerCase()]));
		expect(cards).toHaveLength(1);
		expect(cards[0]?.avatarUrl).toBeNull();
	});
});

/**
 * What the 2026-09-18 crawl still found after the county lookup shipped: 347
 * redirecting /elections links across 79 destinations, plus 346 breadcrumb 404s.
 * Four shapes, each asserted here on the canonical URL, since a redirect or a
 * 404 is exactly what these have to exclude.
 */
describe('the link shapes the first county-lookup pass missed', () => {
	// Real production geography. Where two cities in a state share a name the feed
	// disambiguates the city's own slug with a county suffix, and its countyName
	// then names the other county — so Oakwood (Cuyahoga) really does canonicalise
	// under Montgomery County. The lookup is the authority either way; the point
	// here is that the county segment comes from it rather than from the slug text.
	const COUNTY_SLUGS = new Set([
		'ga/fulton-county',
		'nv/clark-county',
		'oh/montgomery-county',
		'ok/choctaw-county',
		'ok/oklahoma-county',
	]);
	const LOOKUP = new Map([
		['nv/las-vegas', 'nv/clark-county'],
		['oh/oakwood-cuyahoga-county', 'oh/montgomery-county'],
		['ok/choctaw', 'ok/oklahoma-county'],
	]);

	const trailFor = (stateCode: string, raceSlug: string, positionLevel: string | null) =>
		buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode,
			raceSlug,
			positionLevel,
			positionName: 'The Office',
			citySlugToCountySlug: LOOKUP,
			countySlugs: COUNTY_SLUGS,
		});
	const hrefs = (trail: ReturnType<typeof buildBreadcrumbTrail>) => trail.map(c => c.href);

	/** 142 links. `looksLikeCountySlugSegment` read the city's own suffix as a county. */
	test('a city whose slug carries a county suffix still gets its county', () => {
		expect(hrefs(trailFor('OH', 'oh/oakwood-cuyahoga-county/city-legislature', 'CITY'))).toContain(
			'/elections/oh/montgomery-county/oakwood-cuyahoga-county/position/city-legislature',
		);
	});

	/** 91 links. A judicial or county office seated in a city took no city branch at all. */
	test('a non-city office seated in a city still gets its county', () => {
		expect(hrefs(trailFor('NV', 'nv/las-vegas/justice-of-the-peace-judicial', 'JUDICIAL'))).toContain(
			'/elections/nv/clark-county/las-vegas/position/justice-of-the-peace-judicial',
		);
	});

	/** A genuine county race has no city to expand, and keeps the county crumb it had. */
	test('a county race is left alone', () => {
		const trail = trailFor('GA', 'ga/fulton-county/county-clerk', 'COUNTY');
		expect(hrefs(trail)).toEqual([
			'/elections',
			'/elections/ga',
			'/elections/ga/fulton-county',
			'/elections/ga/fulton-county/position/county-clerk',
			undefined,
		]);
	});

	/** 346 of the 370 broken links: a joint office's role segment sat in the county slot. */
	test('a joint office role is not linked as a place', () => {
		const trail = trailFor('GA', 'ga/state-insurance-commissioner/fire-safety-commissioner-joint', 'STATE');
		expect(hrefs(trail)).not.toContain('/elections/ga/state-insurance-commissioner');
		expect(trail.map(c => c.label)).toEqual(['Elections', 'Georgia', 'The Office', 'Jane Doe']);
	});

	/**
	 * A place name with a slash in it ("Choctaw/Nicoma Park Schools") splits across
	 * two slots. Choctaw is a real city, which is why the county slot is checked
	 * against counties only: linked there it sent the trail, and the "Explore
	 * Elections" band, to a different county's towns.
	 */
	test('a slashed place name is not linked as a county', () => {
		const trail = trailFor('OK', 'ok/choctaw/nicoma-park-schools/local-school-board', 'LOCAL');
		expect(hrefs(trail)).not.toContain('/elections/ok/choctaw');
		expect(hrefs(trail)).not.toContain('/elections/ok/choctaw/nicoma-park-schools');
	});

	/**
	 * Every subplace-depth /elections URL in the sitemap is a joint office, so the
	 * slot below the city is never a place even when the county and city above it
	 * both check out.
	 */
	test('nothing below the city is linked', () => {
		const trail = trailFor('NV', 'nv/clark-county/las-vegas/ward-1/city-legislature', 'CITY');
		expect(hrefs(trail)).toEqual([
			'/elections',
			'/elections/nv',
			'/elections/nv/clark-county',
			'/elections/nv/clark-county/las-vegas',
			'/elections/nv/clark-county/las-vegas/ward-1/position/city-legislature',
			undefined,
		]);
	});

	/** Without the lookups the guard is inert, so fixtures and pure unit tests are unchanged. */
	test('omitting the lookups keeps the previous shape', () => {
		const trail = buildBreadcrumbTrail({
			displayName: 'Jane Doe',
			stateCode: 'GA',
			raceSlug: 'ga/state-insurance-commissioner/fire-safety-commissioner-joint',
			positionLevel: 'STATE',
			positionName: 'The Office',
		});
		expect(hrefs(trail)).toContain('/elections/ga/state-insurance-commissioner');
	});
});

describe('deriveElectionsIndexTier', () => {
	const COUNTY_SLUGS = new Set(['ok/choctaw-county', 'ok/oklahoma-county']);

	test('lists sibling cities when the county slot holds a real county', () => {
		expect(
			deriveElectionsIndexTier('/elections/ok/oklahoma-county/choctaw/position/city-legislature', 'CITY', COUNTY_SLUGS),
		).toEqual({ tier: 'city', countySlug: 'ok/oklahoma-county' });
	});

	/** `ok/choctaw` is a city, so the band was listing Choctaw County's towns as neighbours. */
	test('falls back to the state list when the county slot is not a county', () => {
		expect(
			deriveElectionsIndexTier('/elections/ok/choctaw/nicoma-park-schools/position/local-school-board', 'LOCAL', COUNTY_SLUGS),
		).toEqual({ tier: 'state', countySlug: null });
	});
});

// The Shawn Saindon report (Dec 2026): election-api loads a Nov 3 winner's new
// term before it flags it current, so a first-time winner read as "Former".
describe('a term just won reads as elected, not former', () => {
	afterEach(() => setSystemTime());

	const winner = (office: Partial<PersonOfficeHolder>) =>
		makePerson({
			fullName: 'Shawn Saindon',
			Candidacies: [{ id: 'c1', positionName: 'Maine House of Representatives - District 44', Race: { electionDate: '2026-11-03' } }],
			OfficeHolders: [makeOffice({ officeTitle: 'Maine House of Representatives - District 44', ...office })],
		});

	test('a new term not yet flagged current makes an officeholder tagged Elected', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2026-12-09', endAt: '2028-12-06' }), null);
		expect(view.persona).toBe('officeholder');
		expect(view.electLabel).toBe('Elected');
		expect(view.roleTitle).toBe('Maine House of Representatives - District 44');
		expect(view.recentExperience[0]?.status).toBe('Elected');
	});

	test('once the start date arrives and the flag still lags, it reads Incumbent', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2026-12-02', endAt: '2028-12-06' }), null);
		expect(view.persona).toBe('officeholder');
		expect(view.electLabel).toBeNull();
		expect(view.roleTitle).toBe('Maine House of Representatives - District 44');
		expect(view.recentExperience[0]?.status).toBe('Incumbent');
	});

	test('six months past the start with no flag, it goes back to former', () => {
		setSystemTime(new Date('2027-06-03T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2026-12-02', endAt: '2028-12-06' }), null);
		expect(view.persona).toBe('past');
	});

	test('a term starting next year counts too', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2027-01-06', endAt: '2031-01-01' }), null);
		expect(view.persona).toBe('officeholder');
		expect(view.electLabel).toBe('Elected');
	});

	test('someone who left early, whose old term has not run out, stays former', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2024-12-04', endAt: '2027-12-01' }), null);
		expect(view.persona).toBe('past');
		expect(view.electLabel).toBeNull();
		expect(view.roleTitle).toBe('Former Maine House of Representatives - District 44');
	});

	test('a term that has ended stays former', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: false, startAt: '2026-07-01', endAt: '2026-11-30' }), null);
		expect(view.persona).toBe('past');
	});

	test('once the term is flagged current it is a plain incumbent', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(PID, winner({ isCurrent: true, startAt: '2026-12-02', endAt: '2028-12-06' }), null);
		expect(view.persona).toBe('officeholder');
		expect(view.electLabel).toBeNull();
		expect(view.recentExperience[0]?.status).toBe('Incumbent');
	});

	test('a sitting judge who won a retention vote is tagged Retained', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const title = 'California Supreme Court Associate Justice (Retain Evans?)';
		const view = composeView(PID, winner({ officeTitle: title, isCurrent: false, startAt: '2027-01-04', endAt: '2038-12-31' }), null);
		expect(view.persona).toBe('officeholder');
		expect(view.electLabel).toBe('Retained');
		expect(view.recentExperience[0]?.status).toBe('Retained');
	});
});

describe('judicial retention questions are dropped from profile office names', () => {
	afterEach(() => setSystemTime());

	test('the trailing question goes, the office stays', () => {
		expect(withoutRetentionQuestion('California Supreme Court Associate Justice (Retain Evans?)')).toBe(
			'California Supreme Court Associate Justice',
		);
		expect(withoutRetentionQuestion('Court of Appeals Judge (retain Lee)')).toBe('Court of Appeals Judge');
		expect(withoutRetentionQuestion('Maine House of Representatives - District 44')).toBe('Maine House of Representatives - District 44');
		expect(withoutRetentionQuestion('Water Board (Division 2)')).toBe('Water Board (Division 2)');
		expect(withoutRetentionQuestion(null)).toBeNull();
	});

	test('a retained justice reads cleanly everywhere and keeps the Retained tag', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const title = 'California Supreme Court Associate Justice (Retain Evans?)';
		const view = composeView(
			PID,
			makePerson({
				fullName: 'Kelli Evans',
				Candidacies: [{ id: 'c1', positionName: title, Race: { electionDate: '2026-11-03' } }],
				OfficeHolders: [makeOffice({ officeTitle: title, positionName: title, isCurrent: false, startAt: '2027-01-04', endAt: '2038-12-31' })],
			}),
			null,
		);
		expect(view.electLabel).toBe('Retained');
		expect(view.roleTitle).toBe('California Supreme Court Associate Justice');
		expect(view.officeName).toBe('California Supreme Court Associate Justice');
		expect(view.positionName).toBe('California Supreme Court Associate Justice');
		expect(view.recentExperience.map(r => r.title)).toEqual([
			'California Supreme Court Associate Justice',
			'Candidate for California Supreme Court Associate Justice',
		]);
	});
});

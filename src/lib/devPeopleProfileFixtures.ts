/**
 * Dev-only enriched fixtures for the 12 harness /people profiles (states A–L).
 *
 * The live pages fetch from election-api-dev / gp-api-dev, whose seeded records
 * are sparse (1 issue, 1–2 experience rows, no interlinks, no voter density),
 * while the Figma mocks are fully populated. That data-volume gap — not layout —
 * is what keeps the visual-regression `body` band above the 3% gate.
 *
 * When `PEOPLE_DEV_FIXTURES=true`, `resolveView` short-circuits to the enriched
 * view built here (keyed by the exact harness slug), so the SAME render pipeline
 * (`composeView` → `buildPersonSectionOverrides` → template) runs against
 * mock-volume content. This is strictly a local parity aid: prod never sets the
 * flag and reads the real APIs.
 *
 * Persona/state resolution is delegated to the shared `STATE_FIXTURES` matrix so
 * each slug lands on the intended Figma state; only the CONTENT VOLUME (issues,
 * experience, interlinks, density, bios) is enriched on top.
 */
import {
	buildBreadcrumbTrail,
	buildOtherCandidateCards,
	composeView,
	type ExperienceItem,
	type PersonProfileView,
	type ProfileState,
	type RelatedPersonCard,
} from '~/lib/peopleProfile';
import type { PersonItem } from '~/types/people';
import type { PersonPersona } from '~/lib/peopleProfile';
import type { PublicPersonProfile, VoterDensity } from '~/types/people';
import { buildElectionPositionHrefFromRaceSlug } from '~/lib/electionsHelpers';
import { fixtureForState } from '~/testing/peopleProfileFixtures';

/**
 * A realistic race slug (`state/county/city/position`) so the dev pages render
 * the full breadcrumb + position href the same way production does for anyone
 * with a candidacy. The city matches the fixtures' office name so the trail and
 * the section headings name the same place.
 */
const DEV_RACE_SLUG = 'wy/laramie/springfield/city-council';
const DEV_POSITION_NAME = 'Springfield City Council';

function devPositionHref(): string | undefined {
	return buildElectionPositionHrefFromRaceSlug({ slug: DEV_RACE_SLUG, positionLevel: 'CITY' });
}

export function isDevPeopleFixturesEnabled(): boolean {
	return process.env['PEOPLE_DEV_FIXTURES'] === 'true';
}

/**
 * Harness slug → target Figma state + display name (mirrors harness/config.mjs).
 *
 * `partyNames` seeds the held office with more than one party line, which no
 * Figma state covers: fusion voting is a data shape, not a design. The composed
 * page state is then whatever the party rules decide, NOT the `state` here —
 * that only selects the spine/persona shape to start from.
 */
const DEV_PEOPLE: Record<
	string,
	{
		state: ProfileState;
		first: string;
		last: string;
		partyNames?: string[];
		isPledged?: boolean;
		/** Only A carries a date, so the other pledged fixtures show the row without its "Signed on" line. */
		pledgedAt?: string;
		confirmedCandidate?: string;
		/** A concluded run for some other office, kept out of the page's context; see `cuomoShape`. */
		pastRun?: { positionName: string; electionDate: string };
		/** Replaces the synthetic Other Candidates cards with ones built from feed-shaped rows. */
		otherCandidates?: RelatedPersonCard[];
		/** Swaps the held term for one the person has won but election-api does not flag current yet. */
		electTerm?: { startAt: string; endAt: string; officeTitle?: string };
	}
> = {
	'allen-slagle-74eee01a': { state: 'A', first: 'Allen', last: 'Slagle', pledgedAt: '2026-01-01' },
	'tracy-good-ecff49d3': { state: 'B', first: 'Tracy', last: 'Good' },
	'susan-overman-ad914b82': { state: 'C', first: 'Susan', last: 'Overman' },
	'kim-byrd-b77f912d': { state: 'D', first: 'Kim', last: 'Byrd' },
	'rob-zotti-d8c578fb': { state: 'E', first: 'Rob', last: 'Zotti' },
	'tim-ficken-0a951485': { state: 'F', first: 'Tim', last: 'Ficken' },
	'bill-fortner-61a42912': { state: 'G', first: 'Bill', last: 'Fortner' },
	'gregory-schreurs-136cadf0': { state: 'H', first: 'Gregory', last: 'Schreurs' },
	'jeb-hanson-3753676b': { state: 'I', first: 'Jeb', last: 'Hanson' },
	'deb-craft-f88e7434': { state: 'J', first: 'Deb', last: 'Craft' },
	'x-27255f40': { state: 'K', first: 'Jordan', last: 'Reyes' },
	'x-3412f69c': { state: 'L', first: 'Morgan', last: 'Ellis' },
	// Fusion voting, in the order the feed actually sends it: the minor line
	// first. All three start from E (unclaimed officeholder, which E would render
	// empowered) so what the party rules change is visible on the page.
	//
	// A major line hidden at [1] — the Schumer shape. Resolves to the major-party
	// treatment despite leading with Working Families.
	'pat-fusion-fa5104e1': {
		state: 'E',
		first: 'Pat',
		last: 'Fusion',
		partyNames: ['Working Families', 'Democratic'],
		isPledged: true,
	},
	// Several lines, none of them major: still empowered, still pledgeable.
	'wren-coalition-fa5104e2': {
		state: 'E',
		first: 'Wren',
		last: 'Coalition',
		partyNames: ['Working Families', 'Independent'],
		isPledged: true,
		confirmedCandidate: 'Yes',
	},
	// No party says partisan, but the CRM does — the second failsafe.
	'sam-verity-fa5104e3': {
		state: 'E',
		first: 'Sam',
		last: 'Verity',
		partyNames: ['Independent'],
		isPledged: true,
		confirmedCandidate: 'Partisan Candidate',
	},
	// The Cuomo shape (2026-10-09): a former council member whose last run was
	// for mayor, lost. The hero says "Former", and everything under it is about
	// the council seat; the mayoral run is a Recent Experience row only. The
	// Other Candidates list carries the fusion case from the same report: a
	// pledge flag on someone listed on a minor line whose own record carries a
	// Democratic line gets no mark, and a pledged person on a minor line with
	// nothing major anywhere keeps it. The fourth card is the Blakeman shape
	// (2026-10-09): filed on a minor line, in office on two others, labelled
	// "Republican, Conservative Party" the way his own page is.
	'drew-former-fa5104e4': {
		state: 'H',
		first: 'Drew',
		last: 'Former',
		partyNames: ['Independent'],
		pastRun: { positionName: 'Springfield Mayor', electionDate: '2025-11-04' },
		otherCandidates: cuomoShapeOtherCandidates(),
	},
	// The Shawn Saindon shape (Dec 2026): a first-time winner whose only term is
	// the one just won, loaded by election-api before it is flagged current. The
	// hero is tagged "Elected", not "Former".
	'sam-elect-fa5104e5': {
		state: 'H',
		first: 'Sam',
		last: 'Elect',
		partyNames: ['Independent'],
		pastRun: { positionName: DEV_POSITION_NAME, electionDate: '2026-11-03' },
		electTerm: { startAt: '2027-01-06', endAt: '2029-01-03' },
	},
	// The same with a retention vote: a sitting judge's new term reads "Retained".
	'kelli-retain-fa5104e6': {
		state: 'H',
		first: 'Kelli',
		last: 'Retain',
		partyNames: ['Nonpartisan'],
		pastRun: { positionName: DEV_POSITION_NAME, electionDate: '2026-11-03' },
		electTerm: { startAt: '2027-01-04', endAt: '2038-12-31', officeTitle: 'Supreme Court Associate Justice (Retain Retain?)' },
	},
};

function cuomoShapeOtherCandidates(): RelatedPersonCard[] {
	const fusion = '568df699-0000-4000-8000-000000000000';
	const minor = '9bde2363-0000-4000-8000-000000000000';
	const twoLines = '7f0fc558-0000-4000-8000-000000000000';
	const rival = (id: string, fullName: string, over: Partial<PersonItem>): [string, PersonItem] => [
		id,
		{
			id,
			slug: fullName.toLowerCase().replace(/ /g, '-'),
			firstName: fullName.split(' ')[0] ?? null,
			middleName: null,
			lastName: fullName.split(' ')[1] ?? null,
			nickname: null,
			suffix: null,
			fullName,
			bioText: null,
			headshotUrl: null,
			websiteUrl: null,
			linkedinUrl: null,
			facebookUrl: null,
			twitterUrl: null,
			instagramUrl: null,
			state: 'WY',
			isPledged: true,
			...over,
		},
	];
	const persons = new Map<string, PersonItem>([
		rival(fusion, 'Zed Fusion', {
			OfficeHolders: [
				{
					id: 'off-fusion',
					positionName: DEV_POSITION_NAME,
					normalizedPositionName: null,
					officeTitle: 'City Council Member',
					partyNames: ['Working Families', 'Democratic'],
					startAt: '2024-01-01',
					endAt: null,
					termDateSpecificity: null,
					isCurrent: true,
					isAppointed: null,
					numberOfSeats: null,
					state: 'WY',
					subAreaName: null,
					subAreaValue: null,
					websiteUrl: null,
					officePhone: null,
					officeEmail: null,
					mailingCity: null,
					mailingState: null,
				},
			],
		}),
		rival(minor, 'Jo Integrity', { Candidacies: [{ id: 'c-minor', positionName: DEV_POSITION_NAME, party: 'Integrity' }] }),
		rival(twoLines, 'Lee Twolines', {
			isPledged: false,
			OfficeHolders: [
				{
					id: 'off-twolines',
					positionName: 'Springfield County Executive',
					normalizedPositionName: null,
					officeTitle: 'County Executive',
					partyNames: ['Republican', 'Conservative Party'],
					startAt: '2022-01-01',
					endAt: null,
					termDateSpecificity: null,
					isCurrent: true,
					isAppointed: null,
					numberOfSeats: null,
					state: 'WY',
					subAreaName: null,
					subAreaValue: null,
					websiteUrl: null,
					officePhone: null,
					officeEmail: null,
					mailingCity: null,
					mailingState: null,
				},
			],
			Candidacies: [{ id: 'c-twolines', positionName: DEV_POSITION_NAME, party: 'Vote Affordable' }],
		}),
	]);
	return buildOtherCandidateCards(
		[
			{ id: 'row-1', personId: fusion, firstName: 'Zed', lastName: 'Fusion', party: 'Working Families', positionName: DEV_POSITION_NAME },
			{ id: 'row-2', personId: minor, firstName: 'Jo', lastName: 'Integrity', party: 'Integrity', positionName: DEV_POSITION_NAME },
			{ id: 'row-3', personId: 'aaaa0003-0000-4000-8000-000000000000', firstName: 'Pat', lastName: 'Major', party: 'Republican', positionName: DEV_POSITION_NAME },
			{ id: 'row-4', personId: twoLines, firstName: 'Lee', lastName: 'Twolines', party: 'Vote Affordable', positionName: DEV_POSITION_NAME },
		],
		persons,
		'nobody',
		new Set(),
	);
}

/** Deterministic personId from the slug suffix so caching/keys stay stable. */
function personIdFromSuffix(suffix: string): string {
	const hex = suffix.replace(/[^0-9a-f]/gi, '').padEnd(8, '0').slice(0, 8).toLowerCase();
	return `${hex}-0000-4000-8000-000000000000`;
}

const LOREM =
	'Focused on transparent, accountable local government that puts residents first. Building coalitions across the community to deliver practical results on the issues families care about most.';

// Issues WITHOUT a status are the campaign platform ("Campaign Issues"); issues
// WITH one are the in-office record ("Top Priorities While in Office"). The
// frames show these as separate sections, so seed each kind only for the
// personas whose frame has that section.
const CAMPAIGN_ISSUES = [
	{
		issueId: 'issue-housing',
		title: 'Affordable Housing',
		description: 'Expand affordable housing options and streamline permitting for new homes.',
		visible: true,
		status: null,
		transparency: null,
		sortOrder: 0,
	},
	{
		issueId: 'issue-safety',
		title: 'Public Safety & Roads',
		description: 'Repair aging roads and invest in community-based public safety programs.',
		visible: true,
		status: null,
		transparency: null,
		sortOrder: 1,
	},
	{
		issueId: 'issue-transparency',
		title: 'Government Transparency',
		description: 'Publish budgets and votes openly so residents can hold leaders accountable.',
		visible: true,
		status: null,
		transparency: null,
		sortOrder: 2,
	},
] as const;

const IN_OFFICE_ISSUES = [
	{
		issueId: 'issue-tree-canopy',
		title: 'Protecting the tree canopy as we grow',
		description: 'Pair new development with replanting so block-level shade keeps pace with construction.',
		visible: true,
		status: 'IN_PROGRESS',
		transparency: 'Verified',
		sortOrder: 3,
	},
	{
		issueId: 'issue-repaving',
		title: 'Potholes and repaving on Riverside Avenue',
		description: 'Fund the repaving backlog and publish a street-by-street schedule residents can track.',
		visible: true,
		status: 'PRIORITIZED',
		transparency: 'Verified',
		sortOrder: 4,
	},
	{
		issueId: 'issue-fire-staffing',
		title: 'Fire department staffing and response times',
		description: 'Keep every station fully staffed and hold response times under the national benchmark.',
		visible: true,
		status: 'ONGOING',
		transparency: 'Verified',
		sortOrder: 5,
	},
] as const;

function richOverlay(name: string, persona: PersonPersona): Partial<PublicPersonProfile> {
	const ran = persona === 'candidate' || persona === 'both' || persona === 'past';
	const holdsOffice = persona === 'officeholder' || persona === 'both' || persona === 'past';
	return {
		displayName: name,
		bioOverride: `${name} is a lifelong resident and community advocate. ${LOREM}`,
		whyRunning: `I'm running because our community deserves leadership that listens. ${LOREM}`,
		// Accomplishments describe time IN office, so they're seeded only for
		// office-holding personas (officeholder/both/past) — a pure candidate
		// (State A) has none, matching the Figma candidate frames.
		accomplishments: holdsOffice
			? [
					{ title: 'Balanced the district budget without raising taxes', date: '2024' },
					{ title: 'Expanded after-school programs to every neighborhood school', date: '2023' },
					{ title: 'Launched a small-business recovery grant program', date: '2022' },
				]
			: null,
		publicEmail: 'contact@example.org',
		publicPhone: '(307) 555-0142',
		websiteUrl: 'https://example.org',
		governmentWebsiteUrl: 'https://gov.example.org',
		facebookUrl: 'https://facebook.com/example',
		linkedinUrl: 'https://linkedin.com/in/example',
		instagramUrl: 'https://instagram.com/example',
		issues: [
			...(ran ? CAMPAIGN_ISSUES : []),
			...(holdsOffice ? IN_OFFICE_ISSUES : []),
		],
	};
}

function richExperience(persona: PersonPersona): ExperienceItem[] {
	const running = persona === 'candidate' || persona === 'both';
	const rows: ExperienceItem[] = [
		{ title: 'City Council, District 40', organization: 'City of Springfield', term: '2022 – present', status: 'Incumbent', href: '/elections/city-council-40' },
		{ title: 'City Council, District 3', organization: 'City of Springfield', term: '2018 – 2022', status: 'Incumbent', href: '/elections/city-council-3' },
		{ title: 'Candidate for Position, District 3', organization: 'City of Springfield', term: '2014', status: 'Candidate', href: '/elections/position-3' },
		{ title: 'School Board Trustee, At-Large', organization: 'Springfield Unified School District', term: '2010 – 2014', status: null, href: '/elections/school-board' },
	];
	if (running) {
		rows.unshift({ title: `Candidate for ${DEV_POSITION_NAME}`, organization: null, term: '2026 election', status: 'Candidate', href: devPositionHref() ?? null });
	}
	return rows;
}

function relatedCards(prefix: string, count: number, tag: (index: number) => string | null, empoweredEvery = 3): RelatedPersonCard[] {
	const NAMES = ['Garrett Borton', 'Nathan Todd', 'Don Taylor', 'Henry Nessul', 'Vera Huber', 'Gilian Sears', 'Cheri Steinmetz', 'Eric Barlow', 'Marcia Bean', 'Lori Smallwood', 'Serena Lipp', 'Abby Angelos'];
	// Realistic party mix, but ONLY non-partisan/independent people can be
	// GoodParty-empowered — a Republican/Democrat card must never show the
	// "Empowered by GoodParty.org" badge (we only empower non-partisan/3rd-party).
	const PARTIES = ['Nonpartisan', 'Republican', 'Independent', 'Democrat'];
	return Array.from({ length: count }, (_, i) => {
		const subtitle = PARTIES[i % PARTIES.length]!;
		const isMajorParty = subtitle === 'Republican' || subtitle === 'Democrat';
		// Pledged is seeded on a different cycle from empowered, and the two overlap
		// on neither the first nor every card. Production cannot show this at all —
		// the ETL has never written `is_pledged` — so the fixtures are the only place
		// the pledge line renders, and they have to prove it does not ride on the
		// badge: a card can be pledged without being empowered and vice versa.
		return {
			personId: `${prefix}-${i}`,
			name: NAMES[i % NAMES.length]!,
			subtitle,
			href: `/people/${prefix}-${i}`,
			isEmpowered: !isMajorParty && i % empoweredEvery === 0,
			isPledged: !isMajorParty && i % 4 === 2,
			majorParty: isMajorParty,
			tag: tag(i),
			avatarUrl: null,
		};
	});
}

function richVoterDensity(): VoterDensity {
	const cells = Array.from({ length: 48 }, (_, i) => ({
		lat: 41.14 + (i % 8) * 0.01,
		lng: -104.82 + Math.floor(i / 8) * 0.01,
		count: 20 + ((i * 7) % 60),
	}));
	return { coverage: 1, cells };
}

function richElectionsIndex() {
	const counties = ['Albany', 'Big Horn', 'Campbell', 'Carbon', 'Converse', 'Crook', 'Fremont', 'Goshen', 'Hot Springs', 'Johnson', 'Laramie', 'Lincoln', 'Natrona', 'Niobrara', 'Park', 'Platte', 'Sheridan', 'Sublette', 'Sweetwater', 'Teton', 'Uinta', 'Washakie', 'Weston'];
	return {
		stateSlug: 'wy',
		stateName: 'Wyoming',
		entryLevel: 'county' as const,
		entries: counties.map((c) => ({ name: `${c} County`, href: `/elections/${c.toLowerCase().replace(/ /g, '-')}-county`, level: 'county' as const })),
	};
}

/** Builds the enriched dev view for a harness slug, or null if not a dev person. */
export function getDevPersonProfileView(slug: string): PersonProfileView | null {
	const entry = DEV_PEOPLE[slug];
	if (!entry) return null;

	const suffix = slug.slice(slug.lastIndexOf('-') + 1);
	const personId = personIdFromSuffix(suffix);
	const name = `${entry.first} ${entry.last}`;
	const fixture = fixtureForState(entry.state);
	// Real-looking headshot so the hero matches the Figma design (and the harness
	// can compare it un-masked). Deterministic per state. Dev-only.
	const headshotUrl = `https://i.pravatar.cc/320?img=${(entry.state.charCodeAt(0) - 64) % 70}`;

	const person = {
		...fixture.person,
		id: personId,
		firstName: entry.first,
		lastName: entry.last,
		fullName: name,
		...(entry.isPledged === undefined ? {} : { isPledged: entry.isPledged }),
		...(entry.pledgedAt === undefined ? {} : { pledgedAt: entry.pledgedAt }),
		...(entry.confirmedCandidate === undefined ? {} : { confirmedCandidate: entry.confirmedCandidate }),
		// The shared matrix runs its candidacies for a different office (Mayor)
		// than it holds (city council), which is fine for state/gating tests but
		// would show a dev page whose hero names one race while the breadcrumb
		// and position link point at another. Every dev persona is about the one
		// DEV_RACE_SLUG race, so an incumbent here is running for re-election.
		Candidacies: [
			...(fixture.person.Candidacies ?? []).map((c) => ({ ...c, positionName: DEV_POSITION_NAME })),
			...(entry.pastRun
				? [{ id: 'cand-past', positionName: entry.pastRun.positionName, party: 'Independent', state: 'WY', Race: { electionDate: entry.pastRun.electionDate } }]
				: []),
		],
		bioText: `${name} has served the community for over a decade. ${LOREM}`,
		headshotUrl,
		websiteUrl: 'https://example.org',
		facebookUrl: 'https://facebook.com/example',
		linkedinUrl: 'https://linkedin.com/in/example',
		// Office contact/mailing feed the sidebar "Office Contact" / "Office Mailing
		// Address" rows for anyone currently in office (Figma officeholder frames).
		OfficeHolders: (fixture.person.OfficeHolders ?? []).map((o) => ({
			...o,
			// The term's own race slug, as election-api flattens it onto a real term,
			// so the hero's held-office line and its Recent Experience row link.
			positionSlug: DEV_RACE_SLUG,
			positionLevel: 'CITY',
			...(entry.partyNames ? { partyNames: entry.partyNames } : {}),
			...(entry.electTerm ? { ...entry.electTerm, isCurrent: false } : {}),
			officeEmail: 'office@townofexample.gov',
			officePhone: '(307) 555-0100',
			mailingCity: 'Cheyenne',
			mailingState: 'WY',
		})),
	};

	const persona: PersonPersona = fixture.expected.persona;
	const running = persona === 'candidate' || persona === 'both';

	const overlay: PublicPersonProfile | null =
		fixture.overlay.status === 'live'
			? { ...fixture.overlay.profile, personId, ...richOverlay(name, persona), avatarUrl: headshotUrl }
			: null;
	const removed = fixture.overlay.status === 'removed';

	const positionHref = devPositionHref() ?? null;

	const view = composeView(personId, person, overlay, {
		removed,
		stateCode: 'WY',
		positionId: 'pos-dev',
		electionDate: '2026-11-03',
		positionDescription:
			'The County Legislature or Executive Board is the governing body of the county and exercises broad policy-making authority. The Board is charged with implementing policy and overseeing the county budget process and administration.',
		positionHref,
		// Mirror production's trail so reviewers see the real
		// Elections > State > County > City > Position > Name hierarchy rather
		// than the bare `Elections > Name` fallback.
		breadcrumb: buildBreadcrumbTrail({
			displayName: name,
			stateCode: 'WY',
			raceSlug: DEV_RACE_SLUG,
			positionLevel: 'CITY',
			positionName: DEV_POSITION_NAME,
		}),
		// A fixture with a past run shows the spine-built list, so the run appears
		// as the experience row it is on the live page.
		...(entry.pastRun ? {} : { recentExperience: richExperience(persona) }),
		// Running personas get "Other candidates"; the Figma "past" mocks (G/H) are
		// the tallest frames and also carry this section, so include it there too.
		// Other candidates share the subject's race, so one district for all of
		// them; nearby officials hold different seats, so one ward each.
		otherCandidates: entry.otherCandidates ?? (running || persona === 'past' ? relatedCards('other-candidate', 5, () => 'District 5') : []),
		nearbyOfficials: relatedCards('nearby-official', 6, i => `Ward ${i + 1}`),
		voterDensity: richVoterDensity(),
		electionsIndex: richElectionsIndex(),
		officeAddress: ['123 Capitol Avenue', 'Suite 200', 'Cheyenne, WY 82001'],
	});

	return { ...view, canonicalSlug: slug };
}

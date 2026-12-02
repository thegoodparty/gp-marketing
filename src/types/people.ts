// Public /people profile types. The election-api Person + OfficeHolder spine is
// read-only (data-team owned); the gp-api overlay carries the user-editable,
// product-owned fields and the publish/delete state. The two are composed at
// render time (see src/lib/peopleProfile.ts).

export interface PersonOfficeHolder {
	id: string;
	/** Canonical person id (election-api). Present on the /officeholders feed; used to link "Nearby Officials" back to /people. */
	personId?: string | null;
	/** BallotReady position id. Powers "Other Candidates for [Position]" (via Race.positionId). */
	positionId?: string | null;
	/** BallotReady geo id. Powers "Nearby Officials" (same constituency geography). */
	geoId?: string | null;
	/** Census MTFCC of the geo id (G4020 county, G5210 state senate...). BallotReady geo ids repeat across these types. */
	mtfcc?: string | null;
	positionName: string | null;
	normalizedPositionName: string | null;
	officeTitle: string | null;
	partyNames: string[];
	startAt: string | null;
	endAt: string | null;
	termDateSpecificity: string | null;
	isCurrent: boolean | null;
	isAppointed: boolean | null;
	numberOfSeats: number | null;
	state: string | null;
	subAreaName: string | null;
	subAreaValue: string | null;
	websiteUrl: string | null;
	officePhone: string | null;
	officeEmail: string | null;
	mailingCity: string | null;
	mailingState: string | null;
	/**
	 * The office's own most recent race, flattened onto the term by election-api's
	 * attachOfficeContext. This is the only route to a position page for a pure
	 * officeholder, who has no candidacy to borrow a race slug from.
	 */
	positionSlug?: string | null;
	positionLevel?: string | null;
	/** Present when the officeholders feed is fetched with includePosition. */
	Position?: {
		id: string;
		name: string | null;
		level?: string | null;
		description?: string | null;
	} | null;
}

export interface PersonCandidacySummary {
	id: string;
	slug?: string;
	positionName?: string | null;
	party?: string | null;
	state?: string | null;
	raceId?: string | null;
	/** BallotReady's incumbent flag for this run. Null or absent when the feed does not say. */
	isIncumbent?: boolean | null;
	/** Resolved through the candidacy's Race; may be absent unless requested with includeRace. */
	positionId?: string | null;
	/**
	 * The candidacy's race, nested by election-api's persons endpoint (narrow,
	 * non-PII select). Lets "Recent Experience" date a run and link it to its
	 * position page without a second fetch. `slug`/`positionLevel` arrived after
	 * `electionDate` (omni#1425), so treat them as absent on older payloads.
	 */
	Race?: {
		electionDate?: string | null;
		slug?: string | null;
		positionLevel?: string | null;
	} | null;
}

export interface PersonItem {
	id: string;
	slug: string;
	firstName: string | null;
	middleName: string | null;
	lastName: string | null;
	nickname: string | null;
	suffix: string | null;
	fullName: string | null;
	bioText: string | null;
	headshotUrl: string | null;
	websiteUrl: string | null;
	linkedinUrl: string | null;
	facebookUrl: string | null;
	twitterUrl: string | null;
	instagramUrl: string | null;
	state: string | null;
	/** Took the GoodParty pledge (ETL-sourced, read-only). */
	isPledged?: boolean;
	/**
	 * When the person took the pledge, as an ISO date. Not on the election-api
	 * person feed yet: marketing's source for it is the HubSpot deal's closed-won
	 * date, to be carried by the ETL the way `isPledged` is (Emily, 2026-10-06).
	 * Absent until then, and only ever read when `isPledged` is true.
	 */
	pledgedAt?: string | null;
	/**
	 * HubSpot "Confirmed Candidate" (`verified_candidates`), ETL-sourced. Carries
	 * the STORED value, not the CRM's label: `'Yes'` is shown there as "Running".
	 * `'Partisan Candidate'` makes the person ineligible for the pledge outright.
	 *
	 * Not on the election-api person feed yet — until it is, this is absent and
	 * the pledge gating that reads it stays inert (see `confirmedRunning`).
	 */
	confirmedCandidate?: string | null;
	OfficeHolders?: PersonOfficeHolder[];
	Candidacies?: PersonCandidacySummary[];
}

/** Owner-set progress pill on a published issue (mirrors gp-api PersonProfileIssueStatus). */
export type PersonProfileIssueStatus =
	| 'IN_PROGRESS'
	| 'PRIORITIZED'
	| 'ONGOING'
	| 'RESOLVED';

export interface PublicPersonProfileIssue {
	issueId: string;
	title: string | null;
	description: string | null;
	visible: boolean;
	/** Progress pill (IN PROGRESS / PRIORITIZED / ONGOING / RESOLVED); null renders no pill. */
	status: PersonProfileIssueStatus | null;
	transparency: string | null;
	sortOrder: number | null;
}

export interface PersonAccomplishment {
	title: string;
	description?: string | null;
	date?: string | null;
}

/** Owner-authored "Recent Experience" row (gp-api overlay). Mirrors the public whitelist. */
export interface PersonAuthoredExperience {
	title: string;
	organization?: string | null;
	term?: string | null;
	source?: 'ballotready' | 'user' | null;
}

// One precomputed voter-density heat-map cell: an H3 cell centroid + its voter
// count. Aggregated + k-anonymized upstream (people-api) — never a voter or
// household location. See src/components/people/VoterDensityMap.tsx.
export interface VoterDensityCell {
	lat: number;
	lng: number;
	count: number;
}

export interface VoterDensity {
	// rendered_voters / total_voters in [0, 1], or null when unknown. The map is
	// hidden below a coverage threshold so a sparse/unreliable surface is never
	// shown as if it were complete.
	coverage: number | null;
	cells: VoterDensityCell[];
}

export interface PublicPersonProfile {
	personId: string;
	/** Privacy takedown flag from gp-api. When true, render the minimal K/L states. */
	removed?: boolean;
	/**
	 * The person owns a profile that is not live (draft, or deliberately
	 * unpublished). gp-api sends this instead of a 404 so we can tell them apart
	 * from someone who never claimed; every authored field is null either way.
	 */
	unpublished?: boolean;
	displayName: string | null;
	roleTitleOverride: string | null;
	bioOverride: string | null;
	coverImageUrl: string | null;
	avatarUrl: string | null;
	whyRunning: string | null;
	accomplishments: PersonAccomplishment[] | null;
	recentExperience: PersonAuthoredExperience[] | null;
	publicEmail: string | null;
	publicPhone: string | null;
	/** Owner-set office line; falls back to the election-api office spine. */
	officePhone: string | null;
	websiteUrl: string | null;
	/** Official .gov office site, distinct from the personal/campaign website. */
	governmentWebsiteUrl: string | null;
	instagramUrl: string | null;
	tiktokUrl: string | null;
	facebookUrl: string | null;
	twitterUrl: string | null;
	linkedinUrl: string | null;
	defaultTransparency: string | null;
	publishedAt: string | null;
	updatedAt: string;
	issues: PublicPersonProfileIssue[];
}

/**
 * Locks the profile content-section ORDER to the Figma frames.
 *
 * The order regressed repeatedly because it lived as one shared list while the
 * frames actually differ per persona, and nothing asserted it. These cases are
 * transcribed from the frames themselves:
 *   A 1901:50309 (candidate)     B 1901:52117 (officeholder)
 *   C 1901:53123 (both)          G 1958:110869 (past)
 * If a frame changes, update the expectation here and cite the node id.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getDevPersonProfileView } from '~/lib/devPeopleProfileFixtures';
import { composeView } from '~/lib/peopleProfile';
import { chunkCardGroups } from '~/ui/_lib/chunkCardGroups';
import { buildPersonSectionOverrides, pastElectionDisclaimerCopy } from './personSectionOverrides';

function contentCards(slug: string) {
	const view = getDevPersonProfileView(slug);
	if (!view) throw new Error(`no dev fixture for ${slug}`);
	return buildPersonSectionOverrides(view).component_profileContentBlock?.contentCards ?? [];
}

/** Ordered headings of the content well, ignoring the chrome-less raw cards. */
function sectionHeadings(slug: string): string[] {
	return contentCards(slug).flatMap(card => (card.heading ? [card.heading] : []));
}

describe('profile section order matches the Figma frames', () => {
	test('state A — candidate meets other candidates before the office', () => {
		expect(sectionHeadings('allen-slagle-74eee01a')).toEqual([
			'Why I\u2019m Running for Office',
			'Campaign Issues',
			'About Me',
			'Recent Experience',
			// A candidate-only person holds no seat, so the office name comes from
			// the candidacy rather than a held office.
			'Other Candidates for Springfield City Council',
			'About Springfield City Council',
			'District information',
		]);
	});

	test('state B — officeholder leads with the in-office record, district before office', () => {
		expect(sectionHeadings('tracy-good-ecff49d3')).toEqual([
			'Top Priorities While in Office',
			'Accomplishments During This Term',
			'About Me',
			'Recent Experience',
			'District information',
			'About Springfield City Council',
			'Nearby Officials',
		]);
	});

	test('state C — serving and running keeps campaign and in-office issues separate', () => {
		const headings = sectionHeadings('susan-overman-ad914b82');
		expect(headings).toEqual([
			'Why I\u2019m Running for Office',
			'Campaign Issues',
			'About Me',
			'Recent Experience',
			'Other Candidates for Springfield City Council',
			'Top Priorities While in Office',
			'Accomplishments During This Term',
			'About Springfield City Council',
			'District information',
			'Nearby Officials',
		]);
		// The two issue sections must stay distinct — they were previously merged
		// into a single card because every seeded issue carried a status.
		expect(headings.filter(h => h === 'Campaign Issues')).toHaveLength(1);
		expect(headings.filter(h => h === 'Top Priorities While in Office')).toHaveLength(1);
	});

	test('state G — past official opens with About Me and closes with other candidates', () => {
		expect(sectionHeadings('bill-fortner-61a42912')).toEqual([
			'About Me',
			'Recent Experience',
			'Why I Served',
			'Campaign Issues',
			'Top Priorities While in Office',
			'Accomplishments During This Term',
			'District information',
			'About Springfield City Council',
			'Nearby Officials',
			'Other Candidates for Springfield City Council',
		]);
	});

	test('a pure candidate never shows an in-office section', () => {
		const headings = sectionHeadings('allen-slagle-74eee01a');
		expect(headings).not.toContain('Accomplishments During This Term');
		expect(headings).not.toContain('Top Priorities While in Office');
		expect(headings).not.toContain('Nearby Officials');
	});
});

describe('unclaimed pages prompt for every section the claimed page would show', () => {
	/**
	 * The unclaimed frames (D 1917:88035, E 1917:88616, F 1917:89211,
	 * H 1970:113629) carry a prompt per authored section, so a persona must not
	 * lose one just because nobody has written it yet.
	 */
	test('state F — serving and running prompts for campaign AND in-office sections', () => {
		// Guards the premise: if this fixture ever becomes claimed the assertions
		// below would pass on authored content and stop testing the placeholders.
		expect(getDevPersonProfileView('tim-ficken-0a951485')?.claimed).toBe(false);
		const headings = sectionHeadings('tim-ficken-0a951485');
		expect(headings).toContain('Campaign Issues');
		expect(headings).toContain('Top Priorities While in Office');
		expect(headings).toContain('Accomplishments During This Term');
	});

	test('state E — an officeholder prompts for their in-office record, not a campaign', () => {
		const headings = sectionHeadings('rob-zotti-d8c578fb');
		expect(headings).toContain('Top Priorities While in Office');
		expect(headings).toContain('Accomplishments During This Term');
		expect(headings).not.toContain('Campaign Issues');
	});

	test('state D — a candidate is never prompted for an in-office record', () => {
		const headings = sectionHeadings('kim-byrd-b77f912d');
		expect(headings).toContain('Campaign Issues');
		expect(headings).not.toContain('Top Priorities While in Office');
		expect(headings).not.toContain('Accomplishments During This Term');
	});
});

/**
 * Marketing removed the visitor-facing "ask [Name] to complete their profile"
 * card (2026-10-16): each request created a HubSpot voter contact, and the team
 * could not follow through on contacting the candidate or official. Nothing
 * else on the page sends that request, so this guards against the card coming
 * back on any state while the person's own claim block stays.
 */
describe('no page asks visitors to request a profile', () => {
	/** Every Figma state A–L. */
	const ALL_STATES = [
		'allen-slagle-74eee01a',
		'tracy-good-ecff49d3',
		'susan-overman-ad914b82',
		'kim-byrd-b77f912d',
		'rob-zotti-d8c578fb',
		'tim-ficken-0a951485',
		'bill-fortner-61a42912',
		'gregory-schreurs-136cadf0',
		'jeb-hanson-3753676b',
		'deb-craft-f88e7434',
		'x-27255f40',
		'x-3412f69c',
	];

	/**
	 * The prompt was the only content card handed a `personId` (and a
	 * `locationLabel`), so that is what this looks for. This suite runs without a
	 * DOM, so it reads props rather than rendering.
	 */
	test('no state renders the request prompt in the content well', () => {
		for (const slug of ALL_STATES) {
			const prompts = contentCards(slug).filter(card => {
				const props = (card.content as { props?: Record<string, unknown> } | undefined)?.props;
				return Boolean(props && 'personId' in props);
			});
			expect([slug, prompts.length]).toEqual([slug, 0]);
		}
	});
});

/**
 * Marketing removed the claim CTAs from elected-official-only pages (Slack,
 * 2026-08-17) — someone who only holds office has no self-serve product to be
 * sent to. The gate reads `persona !== 'officeholder'`, and the persona that is
 * easy to lose is 'both': `resolvePersona` returns it for someone currently in
 * office AND running now, and they keep the candidate treatment because they
 * have a live candidacy to claim into. Nothing else in the file distinguishes
 * the two, so a future reading of "elected officials" as "anyone in office"
 * would silently take state F's CTAs with it.
 */
describe('claim CTAs are gone from the office-only pages and nowhere else', () => {
	function claimBlock(slug: string): boolean {
		const view = getDevPersonProfileView(slug);
		if (!view) throw new Error(`no dev fixture for ${slug}`);
		return buildPersonSectionOverrides(view).component_claimProfileBlock?.claimed === false;
	}

	test('state E — an unclaimed officeholder is asked for nothing', () => {
		expect(getDevPersonProfileView('rob-zotti-d8c578fb')?.persona).toBe('officeholder');
		expect(claimBlock('rob-zotti-d8c578fb')).toBe(false);
	});

	test('state E falls through to no CTA band at all, not the claimed sign-up one', () => {
		const view = getDevPersonProfileView('rob-zotti-d8c578fb');
		if (!view) throw new Error('no dev fixture for rob-zotti-d8c578fb');
		expect(buildPersonSectionOverrides(view).component_ctaBannerBlock).toEqual({ hidden: true });
	});

	test('states D and F — running, so still asked to claim', () => {
		expect(getDevPersonProfileView('kim-byrd-b77f912d')?.persona).toBe('candidate');
		expect(getDevPersonProfileView('tim-ficken-0a951485')?.persona).toBe('both');
		expect(claimBlock('kim-byrd-b77f912d')).toBe(true);
		expect(claimBlock('tim-ficken-0a951485')).toBe(true);
	});

	// Tom Peterson, Fairfax City (2026-10-20): "Has taken the People First Pledge"
	// above a block asking him to create the account he pledged through.
	test('a pledged candidate with no published profile is not asked to claim', () => {
		const view = getDevPersonProfileView('kim-byrd-b77f912d');
		if (!view) throw new Error('no dev fixture for kim-byrd-b77f912d');
		expect(buildPersonSectionOverrides({ ...view, pledged: true }).component_claimProfileBlock?.claimed).toBe(true);
	});

	// Claimed (A/B/C/G) has nothing to claim, past (H) is not running, major-party
	// (I/J) is not empowered, and removed (K/L) asked us to stop.
	test('every other state hides the claim block', () => {
		const others = [
			'allen-slagle-74eee01a',
			'tracy-good-ecff49d3',
			'susan-overman-ad914b82',
			'bill-fortner-61a42912',
			'gregory-schreurs-136cadf0',
			'jeb-hanson-3753676b',
			'deb-craft-f88e7434',
			'x-27255f40',
			'x-3412f69c',
		];
		for (const slug of others) {
			expect([slug, claimBlock(slug)]).toEqual([slug, false]);
		}
	});

	test('state E keeps its civics spine — this removed the ask, not the page', () => {
		const headings = sectionHeadings('rob-zotti-d8c578fb');
		expect(headings).toContain('Recent Experience');
		expect(headings).toContain('District information');
		expect(headings).toContain('Nearby Officials');
	});
});

/**
 * The hero pledge callout. Marketing's spec keyed the pledge copy off CLAIM
 * status; these pin it to the pledge flag instead, because they are separate
 * facts (see `pledgeAttribution`). State B is the case that proves it: a claimed
 * officeholder is `pledged: false` in the shared matrix, because `isPledged`
 * only ever rolls up from candidacies, so the literal spec would have published
 * "took the People First Pledge" about them.
 *
 * The removal states (K/L) read the same flags as everyone else (Emily,
 * 2026-10-06): K is a Republican, so ineligible; L's spine flag stands.
 *
 * The subject is the persona's: "elected official" for someone who holds or
 * held office, "candidate" for everyone running, including state C (serving
 * and running), whose page leads with the candidacy.
 */
describe('the hero states the pledge fact, not the claim', () => {
	const EXPECTED: Array<[string, string, string, string]> = [
		['A', 'allen-slagle-74eee01a', 'pledged', 'candidate'],
		['B', 'tracy-good-ecff49d3', 'notPledged', 'elected official'],
		['C', 'susan-overman-ad914b82', 'pledged', 'candidate'],
		['D', 'kim-byrd-b77f912d', 'notPledged', 'candidate'],
		['E', 'rob-zotti-d8c578fb', 'notPledged', 'elected official'],
		['F', 'tim-ficken-0a951485', 'notPledged', 'candidate'],
		['G', 'bill-fortner-61a42912', 'notPledged', 'elected official'],
		['H', 'gregory-schreurs-136cadf0', 'notPledged', 'elected official'],
		['I', 'jeb-hanson-3753676b', 'pledgeIneligible', 'candidate'],
		['J', 'deb-craft-f88e7434', 'pledgeIneligible', 'elected official'],
		['K', 'x-27255f40', 'pledgeIneligible', 'candidate'],
		['L', 'x-3412f69c', 'pledged', 'elected official'],
	];

	function hero(slug: string) {
		const view = getDevPersonProfileView(slug);
		if (!view) throw new Error(`no dev fixture for ${slug}`);
		return buildPersonSectionOverrides(view).component_profileHero;
	}

	test('every state resolves to its intended sentence', () => {
		for (const [state, slug, attribution] of EXPECTED) {
			expect([state, hero(slug)?.attribution]).toEqual([state, attribution]);
		}
	});

	test('every state names the right subject', () => {
		for (const [state, slug, , subject] of EXPECTED) {
			expect([state, hero(slug)?.subject]).toEqual([state, subject]);
		}
	});

	test('state B — claimed, but the flag says they have not pledged', () => {
		const view = getDevPersonProfileView('tracy-good-ecff49d3');
		// Guards the premise. If a fixture change ever makes this person pledged,
		// the assertion above stops testing the divergence and starts agreeing with
		// the literal spec by accident.
		expect([view?.claimed, view?.pledged]).toEqual([true, false]);
	});

	test('the other divergence — unclaimed, but they did take the pledge', () => {
		// The bug behind this whole decision: pledged people showing up on
		// unclaimed pages. No fixture carries the combination (the unclaimed
		// fixtures leave the spine flag off), so it is composed here rather than
		// left untested.
		const view = getDevPersonProfileView('kim-byrd-b77f912d');
		if (!view) throw new Error('no dev fixture for kim-byrd-b77f912d');
		const hero = buildPersonSectionOverrides({ ...view, pledged: true }).component_profileHero;
		expect(hero?.attribution).toBe('pledged');
		// Still unclaimed, so the page carries no GoodParty.org mark: the line
		// reports a fact about the person, the mark says whose profile this is.
		expect(hero?.showBrandMark).toBe(false);
	});

	test('a major-party page says ineligible even if the spine flags a pledge', () => {
		// A stale flag from a run under another party must not outrank the party
		// the page currently reports — the two lines would contradict each other.
		const view = getDevPersonProfileView('jeb-hanson-3753676b');
		if (!view) throw new Error('no dev fixture for jeb-hanson-3753676b');
		expect(buildPersonSectionOverrides({ ...view, pledged: true }).component_profileHero?.attribution).toBe(
			'pledgeIneligible',
		);
	});

	test('a CRM "Partisan Candidate" says ineligible without naming a party', () => {
		// The second failsafe behind Mamdani/Cuomo: the CRM can mark someone
		// partisan without a party ever reaching the party spine, and a bad
		// `Pledge Status = Yes` must not outrank that either.
		const view = getDevPersonProfileView('kim-byrd-b77f912d');
		if (!view) throw new Error('no dev fixture for kim-byrd-b77f912d');
		const hero = buildPersonSectionOverrides({
			...view,
			pledged: true,
			pledgeIneligible: true,
		}).component_profileHero;
		expect(hero?.attribution).toBe('pledgeIneligible');
	});

	test('the GoodParty.org mark still follows the claim, not the pledge', () => {
		// Every claimed officeholder is unpledgeable, so keying the mark on the
		// pledge would strip the branding off a whole persona's claimed profiles.
		for (const [state, slug] of [['A', 'allen-slagle-74eee01a'], ['B', 'tracy-good-ecff49d3'], ['G', 'bill-fortner-61a42912']] as const) {
			expect([state, hero(slug)?.showBrandMark]).toEqual([state, true]);
		}
		for (const [state, slug] of [['D', 'kim-byrd-b77f912d'], ['I', 'jeb-hanson-3753676b'], ['K', 'x-27255f40']] as const) {
			expect([state, hero(slug)?.showBrandMark]).toEqual([state, false]);
		}
	});
});

/**
 * The removal states (Figma K 1997:118776 / desktop 1997:118777, L 1997:118282 /
 * desktop 1997:118283) are the two frames with a legal obligation behind them:
 * someone asked us to stop publishing their profile, and we kept the crawlable
 * civics spine on the understanding that everything they or we authored comes
 * off. Nothing pinned that, so any of it could have been restored by a change
 * aimed at another state — the authored slot, the hero photo, the pledge badge
 * and the contact links are all shared code paths.
 *
 * These assert on absence, which is exactly what a visual diff is worst at: the
 * harness scores K/L on a blurred layout metric where a re-appearing avatar or
 * pledge pill is a rounding error.
 */
describe('the removal states publish the civics spine and nothing else', () => {
	const REMOVAL_SLUGS = [
		['K', 'x-27255f40'],
		['L', 'x-3412f69c'],
	] as const;

	/** Every authored section a claimed page can render, in any persona. */
	const AUTHORED_HEADINGS = [
		'Why I\u2019m Running for Office',
		'Why I Served',
		'Campaign Issues',
		'Top Priorities While in Office',
		'Accomplishments During This Term',
		'About Me',
	];

	test('state K — a removed candidate keeps only the public record', () => {
		expect(sectionHeadings('x-27255f40')).toEqual([
			'Recent Experience',
			'Other Candidates for Springfield City Council',
			'About Springfield City Council',
			'District information',
		]);
	});

	test('state L — a removed officeholder keeps only the public record', () => {
		expect(sectionHeadings('x-3412f69c')).toEqual([
			'Recent Experience',
			'District information',
			'About Springfield City Council',
			'Nearby Officials',
		]);
	});

	test('neither removal state renders a single authored section', () => {
		for (const [state, slug] of REMOVAL_SLUGS) {
			const headings = sectionHeadings(slug);
			for (const authored of AUTHORED_HEADINGS) {
				expect([state, authored, headings.includes(authored)]).toEqual([state, authored, false]);
			}
		}
	});

	test('the removal frames carry no card without a heading', () => {
		// The removed request prompt was a chrome-less `raw` card in the well. This
		// catches
		// a future raw card (a banner, a notice) being added to every unclaimed
		// page and silently landing on a page we are meant to have stripped.
		for (const [state, slug] of REMOVAL_SLUGS) {
			expect([state, contentCards(slug).filter(card => !card.heading)]).toEqual([state, []]);
		}
	});

	test('the hero is stripped of the photo but keeps the pledge callout', () => {
		// This asserted `notEndorsed` when it was written, then `none` while
		// removal cleared the pledge flag. Since 2026-10-06 (Emily) a removed
		// profile carries the same callout it would without the request, so the
		// callout here is whatever the flags say — pinned by the matrix above.
		for (const [state, slug] of REMOVAL_SLUGS) {
			const view = getDevPersonProfileView(slug);
			if (!view) throw new Error(`no dev fixture for ${slug}`);
			const hero = buildPersonSectionOverrides(view).component_profileHero;
			expect([state, hero?.profileImageUrl]).toEqual([state, undefined]);
			expect([state, hero?.isEmpowered]).toEqual([state, false]);
			expect([state, hero?.attribution]).not.toEqual([state, 'none']);
		}
	});

	test('the pledge flag survives removal; only party can outrank it', () => {
		// Both removal fixtures seed `isPledged: true`. Pledging is a factual civics
		// flag and removal no longer clears it (Emily, 2026-10-06): K's is outranked
		// by the Republican candidacy, L's stands. This is the assertion that would
		// catch removal creeping back into `pledged`.
		expect(getDevPersonProfileView('x-27255f40')?.pledged).toBe(false);
		expect(getDevPersonProfileView('x-27255f40')?.pledgeIneligible).toBe(true);
		expect(getDevPersonProfileView('x-3412f69c')?.pledged).toBe(true);
	});

	test('the CTA band is hidden rather than swapped for the generic sign-up', () => {
		for (const [state, slug] of REMOVAL_SLUGS) {
			const view = getDevPersonProfileView(slug);
			if (!view) throw new Error(`no dev fixture for ${slug}`);
			expect([state, buildPersonSectionOverrides(view).component_ctaBannerBlock]).toEqual([
				state,
				{ hidden: true },
			]);
		}
	});

	test('the sidebar keeps the persona facts and drops every way to contact them', () => {
		// Contact icons, office email/phone and the mailing address all hang off
		// `view.links` / `view.officeAddress`, which removal empties. The office
		// address in particular is a home-adjacent detail on a page the subject
		// asked us to take down.
		for (const [state, slug] of REMOVAL_SLUGS) {
			const view = getDevPersonProfileView(slug);
			if (!view) throw new Error(`no dev fixture for ${slug}`);
			const sidebar = buildPersonSectionOverrides(view).component_profileContentBlock?.sidebar;
			expect([state, sidebar?.contactIcons ?? []]).toEqual([state, []]);
			expect([state, sidebar?.officeContacts ?? []]).toEqual([state, []]);
			expect([state, sidebar?.officeAddress ?? []]).toEqual([state, []]);
			// Party is public record and stays — losing it would be over-stripping.
			expect([state, Boolean(sidebar?.politicalAffiliation)]).toEqual([state, true]);
		}
	});

	test('K shows its election date; L, who is not running, does not', () => {
		// The Figma removal frames are one generic template that shows both rows on
		// both states (logged in harness/FOLLOWUPS.md as a reference artifact), so
		// the harness cannot arbitrate this. Persona correctness is pinned here.
		const rowLabels = (slug: string) => {
			const view = getDevPersonProfileView(slug);
			if (!view) throw new Error(`no dev fixture for ${slug}`);
			const sidebar = buildPersonSectionOverrides(view).component_profileContentBlock?.sidebar;
			return (sidebar?.topInfos ?? []).map(info => info.label);
		};
		expect(rowLabels('x-27255f40')).toEqual(['Election Date']);
		expect(rowLabels('x-3412f69c')).toEqual([]);
	});
});

describe('card grouping sets the Figma heading levels', () => {
	/** Headings per white card: the first is the 32/44 one, the rest are 24/32. */
	function headingsByCard(slug: string): string[][] {
		return chunkCardGroups(contentCards(slug))
			.map(group => group.flatMap(card => (card.heading ? [card.heading] : [])))
			.filter(headings => headings.length > 0);
	}

	test('state A pairs each lead section with its sub-section', () => {
		expect(headingsByCard('allen-slagle-74eee01a')).toEqual([
			['Why I\u2019m Running for Office', 'Campaign Issues'],
			['About Me', 'Recent Experience'],
			['Other Candidates for Springfield City Council'],
			['About Springfield City Council'],
			['District information'],
		]);
	});

	test('accomplishments sit under the in-office priorities, not beside them', () => {
		expect(headingsByCard('tracy-good-ecff49d3')[0]).toEqual([
			'Top Priorities While in Office',
			'Accomplishments During This Term',
		]);
	});

	test('state C keeps campaign issues and the in-office record in separate cards', () => {
		// The original regression: both issue sections shared a group and merged
		// into one card. sectionHeadings alone cannot catch that — it flattens.
		const cards = headingsByCard('susan-overman-ad914b82');
		expect(cards).toContainEqual(['Why I\u2019m Running for Office', 'Campaign Issues']);
		expect(cards).toContainEqual([
			'Top Priorities While in Office',
			'Accomplishments During This Term',
		]);
	});

	test('state G keeps nearby officials and other candidates in separate cards', () => {
		const cards = headingsByCard('bill-fortner-61a42912');
		expect(cards).toContainEqual(['Nearby Officials']);
		expect(cards).toContainEqual(['Other Candidates for Springfield City Council']);
	});
});

describe('hero', () => {
	test('an incumbent flagged only on the candidacy shows the Incumbent tag and a filled office line', () => {
		const view = composeView(
			'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
			{
				id: 'p1',
				slug: 'jane-doe-aaaaaaaa',
				firstName: 'Jane',
				middleName: null,
				lastName: 'Doe',
				nickname: null,
				suffix: null,
				fullName: 'Jane Doe',
				bioText: null,
				headshotUrl: null,
				websiteUrl: null,
				linkedinUrl: null,
				facebookUrl: null,
				twitterUrl: null,
				instagramUrl: null,
				state: 'DC',
				Candidacies: [{ id: 'c1', positionName: 'ANC 8C08', isIncumbent: true, Race: { electionDate: '2099-11-05' } }],
			},
			null,
		);
		const hero = buildPersonSectionOverrides(view).component_profileHero;
		expect(hero?.tags).toEqual(['Incumbent', 'Candidate']);
		expect(hero?.office).toBe('Candidate for ANC 8C08');
		expect(hero?.secondaryOffice).toBeUndefined();
	});

	test('state C shows the seat held above the candidacy', () => {
		const view = getDevPersonProfileView('susan-overman-ad914b82');
		const hero = buildPersonSectionOverrides(view!).component_profileHero;
		expect(hero?.secondaryOffice).toMatch(/^Candidate for /);
		expect(hero?.office).not.toMatch(/^Candidate for /);
		expect(hero?.tags).toEqual(['Incumbent', 'Candidate']);
		expect(hero?.officeHref).toContain('/elections/');
		expect(hero?.secondaryOfficeHref).toContain('/elections/');
	});

	test('state C links each hero line to its own office, not both to the race', () => {
		// The dev fixture's seat and race are the same office, so their hrefs
		// coincide there; a school board member running for county attorney has
		// two. Give the view two so a swap between the lines would be caught.
		const fixture = getDevPersonProfileView('susan-overman-ad914b82')!;
		const seatHref = '/elections/mn/olmsted-county/rochester/position/school-board';
		const raceHref = '/elections/mn/olmsted-county/position/county-attorney';
		const hero = buildPersonSectionOverrides({ ...fixture, currentOfficeHref: seatHref, positionHref: raceHref })
			.component_profileHero;
		expect(hero?.officeHref).toBe(seatHref);
		expect(hero?.secondaryOfficeHref).toBe(raceHref);
	});

	test('a candidate-only hero has no second office line', () => {
		const view = getDevPersonProfileView('allen-slagle-74eee01a');
		const hero = buildPersonSectionOverrides(view!).component_profileHero;
		expect(hero?.secondaryOffice).toBeUndefined();
		expect(hero?.office).toMatch(/^Candidate for /);
	});
});

describe('breadcrumb', () => {
	test('dev profiles render the full location trail, not just Elections > Name', () => {
		const view = getDevPersonProfileView('allen-slagle-74eee01a');
		expect(view!.breadcrumb.map(crumb => crumb.label)).toEqual([
			'Elections',
			'Wyoming',
			'Laramie',
			'Springfield',
			'Springfield City Council',
			'Allen Slagle',
		]);
	});

	// The loader can hand the page a context office that is not the sidebar's
	// `officeName`: a past official's last run, or the race someone in office is
	// running in. The two civic headings follow the context, because that is
	// where their body comes from (Cuomo, 2026-10-09).
	test('the About and Other Candidates headings name the context office, not the held one', () => {
		const view = getDevPersonProfileView('bill-fortner-61a42912');
		const cards = buildPersonSectionOverrides({ ...view!, positionName: 'New York City Mayor' }).component_profileContentBlock?.contentCards ?? [];
		const headings = cards.flatMap(card => (card.heading ? [card.heading] : []));
		expect(headings).toContain('About New York City Mayor');
		expect(headings).toContain('Other Candidates for New York City Mayor');
		expect(headings.filter(h => h.includes(view!.officeName!))).toEqual([]);
	});

	test('every dev persona names one office in the trail, the hero, and the sections', () => {
		for (const slug of ['allen-slagle-74eee01a', 'tracy-good-ecff49d3', 'susan-overman-ad914b82', 'bill-fortner-61a42912']) {
			const view = getDevPersonProfileView(slug);
			const positionCrumb = view!.breadcrumb.at(-2)?.label;
			expect(positionCrumb).toBe(view!.officeName ?? undefined);
			expect(sectionHeadings(slug)).toContain(`About ${positionCrumb}`);
		}
	});
});

/**
 * The claimed-state CTA band shipped with `buttonType: 'signup'`, which renders
 * a bare <button> — no href, no click handler — so "Learn more" was a dead end
 * on every claimed profile while still firing a sign-up analytics event. The
 * button types that carry no destination of their own are the trap, so assert
 * the destination rather than the type.
 */
describe('the claimed CTA band button goes somewhere', () => {
	const CLAIMED_STATES = [
		['A', 'allen-slagle-74eee01a'],
		['B', 'tracy-good-ecff49d3'],
		['C', 'susan-overman-ad914b82'],
		['G', 'bill-fortner-61a42912'],
	] as const;

	test('every claimed state renders the band with a real link', () => {
		for (const [state, slug] of CLAIMED_STATES) {
			const view = getDevPersonProfileView(slug);
			if (!view) throw new Error(`no dev fixture for ${slug}`);
			expect([state, view.claimed]).toEqual([state, true]);
			const button = buildPersonSectionOverrides(view).component_ctaBannerBlock?.button;
			expect([state, button && 'href' in button ? button.href : undefined]).toEqual([state, '/about']);
		}
	});
});

/**
 * The pledge band and the hero line that points at it, across all twelve states.
 *
 * The band is an explainer written in the third person ("Candidates run and
 * serve as…"), so it states nothing about the person whose page it is on. That
 * is what lets it run everywhere (marketing, 2026-09-15) and what lets the
 * negative and ineligible hero lines link to it: the reader who is told this
 * person has not taken the pledge can still go find out what the pledge is.
 *
 * The button is the one thing that reads the person's status — "Take the pledge"
 * only where the hero says they have not taken it. Ineligible keeps "Learn more"
 * deliberately: a major-party affiliate cannot take it, so inviting them to is a
 * dead end.
 *
 * Asserted per state off the real fixtures, because these three outputs are
 * driven by two different flags (`claimed` and `isPledged`) plus party class,
 * and eyeballing one profile proves nothing about the other eleven.
 */
describe('the pledge band across the twelve profile states', () => {
	const LEARN_MORE = { buttonType: 'internal', href: '/about', label: 'Learn more' } as const;
	const TAKE_THE_PLEDGE = {
		buttonType: 'signup',
		label: 'Take the pledge',
		analytics: { event: 'takePledgeClick', properties: { source: 'pledge_block' } },
	} as const;

	/** slug → [expected hero attribution, expected band button] */
	const STATES = {
		'allen-slagle-74eee01a': ['pledged', LEARN_MORE], // A claimed candidate
		'tracy-good-ecff49d3': ['notPledged', TAKE_THE_PLEDGE], // B claimed officeholder
		'susan-overman-ad914b82': ['pledged', LEARN_MORE], // C claimed both
		'kim-byrd-b77f912d': ['notPledged', TAKE_THE_PLEDGE], // D unclaimed candidate
		'rob-zotti-d8c578fb': ['notPledged', TAKE_THE_PLEDGE], // E unclaimed officeholder
		'tim-ficken-0a951485': ['notPledged', TAKE_THE_PLEDGE], // F unclaimed both
		'bill-fortner-61a42912': ['notPledged', TAKE_THE_PLEDGE], // G claimed past
		'gregory-schreurs-136cadf0': ['notPledged', TAKE_THE_PLEDGE], // H unclaimed past
		'jeb-hanson-3753676b': ['pledgeIneligible', LEARN_MORE], // I major-party candidate
		'deb-craft-f88e7434': ['pledgeIneligible', LEARN_MORE], // J major-party officeholder
		// Removal reads the same flags as everyone else (Emily, 2026-10-06).
		'x-27255f40': ['pledgeIneligible', LEARN_MORE], // K removal requested, Republican candidate
		'x-3412f69c': ['pledged', LEARN_MORE], // L removal requested, pledged officeholder
	} as const;

	const overridesFor = (slug: string) => {
		const view = getDevPersonProfileView(slug);
		if (!view) throw new Error(`no dev fixture for ${slug}`);
		return buildPersonSectionOverrides(view);
	};

	test('the band renders on every state', () => {
		for (const slug of Object.keys(STATES)) {
			expect([slug, overridesFor(slug).component_goodPartyOrgPledge?.hidden]).toEqual([slug, false]);
		}
	});

	test('every hero callout agrees with the band on the pledge fact', () => {
		// The callout explains the pledge through its own pop-up now, so it no
		// longer links down to the band; the two just have to tell one story.
		for (const [slug, [attribution]] of Object.entries(STATES)) {
			const hero = overridesFor(slug).component_profileHero;
			expect([slug, hero?.attribution]).toEqual([slug, attribution]);
		}
	});

	test('only the "has not taken" states invite you to take the pledge', () => {
		for (const [slug, [, button]] of Object.entries(STATES)) {
			expect([slug, overridesFor(slug).component_goodPartyOrgPledge?.button]).toEqual([slug, button]);
		}
	});

	test('a removed profile is never invited to take the pledge, even when unpledged', () => {
		// Neither removal fixture is "has not taken" (K is partisan, L pledged), so
		// the case is composed: a removed, non-partisan, unpledged person keeps the
		// "has not yet taken" callout in the hero but gets "Learn more" below
		// (Emily, 2026-10-06). It used to fall out of `attribution === 'none'`.
		const view = getDevPersonProfileView('x-3412f69c');
		if (!view) throw new Error('no dev fixture for x-3412f69c');
		const overrides = buildPersonSectionOverrides({ ...view, pledged: false });
		expect(overrides.component_profileHero?.attribution).toBe('notPledged');
		expect(overrides.component_goodPartyOrgPledge?.button).toEqual(LEARN_MORE);
	});

	/**
	 * `signup` and `login` rendered a bare <button> with no destination until
	 * 2026-09-14, which is how a dead "Learn more" shipped on every claimed
	 * profile. Assert the type still carries one so this button cannot regress
	 * into the same dead end.
	 */
	test('the take-the-pledge button has a destination', async () => {
		const { APP_SIGN_UP_HREF } = await import('~/lib/analytics');
		expect(APP_SIGN_UP_HREF).toMatch(/^https:\/\/app\.goodparty\.org\/sign-up$/);
	});
});

describe('Recent Experience rows show the organization the owner typed', () => {
	// The product app's editor has an Organization field per row. The field
	// reached the view all along but the row never printed it, so "President"
	// rows shipped without saying president of what.
	test('an authored organization renders between the title and the term', () => {
		const view = getDevPersonProfileView('allen-slagle-74eee01a');
		if (!view) throw new Error('no dev fixture');
		const card = buildPersonSectionOverrides({
			...view,
			recentExperience: [
				{ title: 'President', organization: 'San Juan County Clerks Association', term: '2021-Present', status: null, href: null },
			],
		}).component_profileContentBlock?.contentCards?.find(c => c.heading === 'Recent Experience');
		const markup = renderToStaticMarkup(card?.content as ReactElement);
		expect(markup).toContain('President');
		expect(markup.indexOf('San Juan County Clerks Association')).toBeGreaterThan(markup.indexOf('President'));
		expect(markup.indexOf('2021-Present')).toBeGreaterThan(markup.indexOf('San Juan County Clerks Association'));
	});

	test('a row without an organization renders no empty line', () => {
		const view = getDevPersonProfileView('allen-slagle-74eee01a');
		if (!view) throw new Error('no dev fixture');
		const card = buildPersonSectionOverrides({
			...view,
			recentExperience: [{ title: 'Chief Deputy Clerk', organization: null, term: '2024-Present', status: null, href: null }],
		}).component_profileContentBlock?.contentCards?.find(c => c.heading === 'Recent Experience');
		const markup = renderToStaticMarkup(card?.content as ReactElement);
		expect(markup.match(/<span[^>]*text-body-2[^>]*>/g)?.length).toBe(1);
	});
});

describe('the past-election disclaimer dates the last run from the record', () => {
	const GUIDE = 'Please see our updated voter guide for information about upcoming elections, candidates, and current elected officials.';

	/** The raw blue card at the top of a former official's content well. */
	function disclaimerMarkup(slug: string): string {
		const card = contentCards(slug).find(c => c.raw);
		if (!card) throw new Error(`no disclaimer card for ${slug}`);
		return renderToStaticMarkup(card.content as ReactElement);
	}

	test('a former official with a dated past run names its year, not the context race', () => {
		// The context race defers to the held office for a former official, so
		// `electionDate` is empty here; the year has to come from the run itself.
		const view = getDevPersonProfileView('drew-former-fa5104e4');
		if (!view) throw new Error('no dev fixture');
		expect(view.persona).toBe('past');
		expect(view.lastRanYear).toBe('2025');
		expect(disclaimerMarkup('drew-former-fa5104e4')).toContain(
			`According to our records, ${view.displayName} last ran for office in 2025. ${GUIDE}`,
		);
	});

	test('a former official with no dated run drops the whole first sentence', () => {
		const view = getDevPersonProfileView('bill-fortner-61a42912');
		if (!view) throw new Error('no dev fixture');
		expect(view.persona).toBe('past');
		expect(view.lastRanYear).toBeNull();
		const markup = disclaimerMarkup('bill-fortner-61a42912');
		expect(markup).toContain(GUIDE);
		expect(markup).not.toContain('According to our records');
		expect(markup).not.toContain('last ran for office');
	});

	test('the copy never trails off without a year', () => {
		expect(pastElectionDisclaimerCopy({ displayName: 'James "Bubba" T. Cobb', lastRanYear: null })).toBe(GUIDE);
		expect(pastElectionDisclaimerCopy({ displayName: 'James "Bubba" T. Cobb', lastRanYear: '2026' })).toBe(
			`According to our records, James "Bubba" T. Cobb last ran for office in 2026. ${GUIDE}`,
		);
	});
});

describe('unclaimed placeholder cards', () => {
	// Marketing's copy (Emily, 2026-10-20): a plain "has not … yet" line per section.
	test('state F says what each section is still missing', () => {
		const view = getDevPersonProfileView('tim-ficken-0a951485');
		if (!view) throw new Error('no dev fixture for tim-ficken-0a951485');
		const name = view.displayName;
		const copy = Object.fromEntries(
			contentCards('tim-ficken-0a951485').flatMap(card =>
				card.heading ? [[card.heading, renderToStaticMarkup(card.content as ReactElement).replace(/<[^>]*>/g, '')]] : [],
			),
		);
		expect(copy['Why I’m Running for Office']).toBe(`${name} has not filled out this section yet.`);
		expect(copy['Campaign Issues']).toBe(`${name} has not shared their top campaign issues yet.`);
		expect(copy['Top Priorities While in Office']).toBe(`${name} has not shared their top priorities yet.`);
		expect(copy['Accomplishments During This Term']).toBe(`${name} has not listed any accomplishments yet.`);
		expect(copy['About Me']).toBe(`${name} has not filled out this section yet.`);
	});
});

// A term just won and not yet flagged current (PR #570 review): the hero said
// Elected while the sidebar still hid the term and office contacts, and a
// winner who was also on a later ballot read as a bare candidate.
describe('a term just won is shown as held everywhere on the page', () => {
	afterEach(() => setSystemTime());

	test('the sidebar shows the upcoming term and the office contacts', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = getDevPersonProfileView('sam-elect-fa5104e5');
		const overrides = buildPersonSectionOverrides(view!);
		expect(overrides.component_profileHero?.tags).toEqual(['Elected']);
		const sidebar = overrides.component_profileContentBlock?.sidebar;
		expect((sidebar?.topInfos ?? []).map(info => info.label)).toContain('Upcoming Term');
		expect(sidebar?.officeContacts?.length ?? 0).toBeGreaterThan(0);
		expect(sidebar?.officeAddress?.length ?? 0).toBeGreaterThan(0);
	});

	test('a winner also running again keeps the seat above the candidacy', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = composeView(
			'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
			{
				id: 'p2',
				slug: 'sam-elect-bbbbbbbb',
				firstName: 'Sam',
				middleName: null,
				lastName: 'Elect',
				nickname: null,
				suffix: null,
				fullName: 'Sam Elect',
				bioText: null,
				headshotUrl: null,
				websiteUrl: null,
				linkedinUrl: null,
				facebookUrl: null,
				twitterUrl: null,
				instagramUrl: null,
				state: 'ME',
				Candidacies: [{ id: 'c1', positionName: 'Maine Governor', Race: { electionDate: '2099-11-05' } }],
				OfficeHolders: [
					{
						id: 'o1',
						positionName: null,
						normalizedPositionName: null,
						officeTitle: 'Maine House of Representatives - District 44',
						partyNames: [],
						startAt: '2026-12-09',
						endAt: '2028-12-06',
						termDateSpecificity: null,
						isCurrent: false,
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
					},
				],
			},
			null,
		);
		expect(view.persona).toBe('both');
		expect(view.roleTitle).toBe('Maine House of Representatives - District 44');
		expect(view.secondaryRoleTitle).toBe('Candidate for Maine Governor');
		expect(view.termLabel).not.toBeNull();
		expect(buildPersonSectionOverrides(view).component_profileHero?.tags).toEqual(['Elected', 'Candidate']);
	});
});

// Mark L. Wilson (2026-12-02): a candidate whose only run was in 2024 never
// held office, so the page read as a live candidacy with no note that the race
// is over. This year's races wait for results.
describe('a candidate whose runs are all in earlier years gets the past-election note', () => {
	const candidate = (electionDate: string) =>
		composeView(
			'cccccccc-cccc-cccc-cccc-cccccccccccc',
			{
				id: 'p3',
				slug: 'mark-wilson-cccccccc',
				firstName: 'Mark',
				middleName: null,
				lastName: 'Wilson',
				nickname: null,
				suffix: null,
				fullName: 'Mark Wilson',
				bioText: null,
				headshotUrl: null,
				websiteUrl: null,
				linkedinUrl: null,
				facebookUrl: null,
				twitterUrl: null,
				instagramUrl: null,
				state: 'FL',
				Candidacies: [{ id: 'c1', positionName: 'Highlands County Commission - District 3', Race: { electionDate } }],
			},
			null,
		);
	const noteCopy = (view: ReturnType<typeof candidate>) =>
		contentCardsFor(view).some(card => card.raw === true && renderToStaticMarkup(card.content as ReactElement).includes('last ran for office'));

	function contentCardsFor(view: ReturnType<typeof candidate>) {
		return buildPersonSectionOverrides(view).component_profileContentBlock?.contentCards ?? [];
	}

	afterEach(() => setSystemTime());

	test('a 2024 run shows the note and keeps the candidate title', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		const view = candidate('2024-11-05');
		expect(view.persona).toBe('candidate');
		expect(view.roleTitle).toBe('Candidate for Highlands County Commission - District 3');
		expect(view.showPastElectionNote).toBe(true);
		expect(noteCopy(view)).toBe(true);
	});

	test('a run earlier this year waits for results', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		expect(candidate('2026-11-03').showPastElectionNote).toBe(false);
	});

	test('the same run gets the note once the year turns', () => {
		setSystemTime(new Date('2027-01-02T17:00:00Z'));
		expect(candidate('2026-11-03').showPastElectionNote).toBe(true);
	});

	test('an upcoming run never shows it', () => {
		setSystemTime(new Date('2026-12-02T17:00:00Z'));
		expect(candidate('2028-11-07').showPastElectionNote).toBe(false);
	});
});

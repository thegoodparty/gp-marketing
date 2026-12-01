import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getCandidateBySlug, findCampaignByRace, getRemovedPersonIds, resolveRaceElectionHrefs } from '~/lib/electionsApi';
import { candidateAvatarUrl, loadPersonProfile } from '~/lib/peopleProfile';
import { candidatePeopleRedirectEnabled } from '~/lib/env';
import {
	formatElectionDateFromApi,
	formatSidebarLinkLabel,
	formatTermLength,
	htmlToPlainText,
	inferSidebarLinkIcon,
	prependClaimedWebsiteIfNew,
	resolveClaimedCustomIssueText,
	resolveClaimedTextField,
	resolveProfileAboutText,
	resolveWebsiteIssueText,
} from '~/lib/electionsHelpers';
import type { SectionOverrides } from '~/PageSections';
import type { CandidacyItem, FindByRaceIdResponse } from '~/types/elections';
import type { ProfileData, OfficeData } from '~/PageSections/ProfileContentBlockSection';
import { SITE_NAME } from '~/lib/url';
import { buildProfileTokens } from '~/lib/electionsTemplateHelpers';
import { renderElectionTemplatePage } from '~/lib/renderElectionTemplatePage';

export const revalidate = 3600;

export async function generateStaticParams(): Promise<{ slug: string[] }[]> {
	return [];
}

function buildSectionOverrides(
	candidate: CandidacyItem,
	claimed: FindByRaceIdResponse | null,
	electionHrefs: { positionHref?: string },
	removedPersonIds: ReadonlySet<string> | null,
): SectionOverrides {
	const candidateName = [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') || 'Candidate';
	const office = candidate.positionName ?? 'Office';
	const isClaimed = !!claimed;

	const profileData: ProfileData = {
		aboutMe: resolveProfileAboutText(candidate.about, claimed),
		whyRunning:
			htmlToPlainText(claimed?.website?.content?.about?.bio) ??
			resolveClaimedTextField(claimed?.details?.pastExperience),
		topIssues: buildTopIssues(candidate, claimed),
	};

	const links: OfficeData['links'] = [];
	if (candidate.urls?.length) {
		candidate.urls.forEach((url, i) => {
			links.push({
				label: formatSidebarLinkLabel(url, i),
				icon: inferSidebarLinkIcon(url),
				href: url,
			});
		});
	}
	if (candidate.email) {
		links.push({
			label: 'Email',
			icon: 'mail',
			href: `mailto:${candidate.email}`,
		});
	}
	if (claimed?.details?.website) {
		const merged = prependClaimedWebsiteIfNew(links ?? [], claimed.details.website);
		links.length = 0;
		links.push(...merged);
	}

	const racePositionHref = electionHrefs.positionHref;

	const officeData: OfficeData = {
		links: links.length ? links : undefined,
		aboutOffice: candidate.positionDescription ?? candidate.Race?.positionDescription,
		termLength: formatTermLength(candidate.electionFrequency ?? candidate.Race?.frequency),
		electionDate: candidate.Race?.electionDate
			? formatElectionDateFromApi(candidate.Race.electionDate)
			: undefined,
		ctaHref: racePositionHref,
		ctaLabel: racePositionHref ? 'View office details' : undefined,
	};

	return {
		component_breadcrumbBlock: {
			breadcrumbs: [
				{ href: '/', label: 'Home' },
				// The candidate listing pages are retired; the position page carries the list.
				...(electionHrefs.positionHref ? [{ href: electionHrefs.positionHref, label: 'Candidates' }] : [{ label: 'Candidates' }]),
				{ label: candidateName },
			],
		},
		component_profileHero: {
			candidateName,
			office,
			profileImageUrl:
				candidateAvatarUrl(candidate.personId, candidate.image, claimed?.avatar, removedPersonIds) ?? undefined,
			isEmpowered: isClaimed,
		},
		component_profileContentBlock: {
			profileData,
			officeData,
		},
		component_claimProfileBlock: {
			claimed: isClaimed,
			candidateName,
			partyAffiliation: claimed?.details?.party ?? candidate.party,
			layout: 'banner',
		},
	};
}

function buildTopIssues(
	candidate: CandidacyItem,
	claimed: FindByRaceIdResponse | null,
): string | undefined {
	const parts: string[] = [];

	if (candidate.Stances?.length) {
		for (const s of candidate.Stances) {
			const title = s.Issue?.name ?? 'Issue';
			const desc = s.stanceStatement ?? '';
			if (desc) {
				parts.push(`${title}\n\n${desc}`);
			} else {
				parts.push(title);
			}
		}
	}

	const websiteIssues = claimed?.website?.content?.about?.issues;
	let addedWebsiteIssues = false;
	if (websiteIssues?.length) {
		for (const issue of websiteIssues) {
			const text = resolveWebsiteIssueText(issue);
			if (text) {
				parts.push(text);
				addedWebsiteIssues = true;
			}
		}
	}
	if (!addedWebsiteIssues && claimed?.details?.customIssues?.length) {
		for (const ci of claimed.details.customIssues) {
			parts.push(resolveClaimedCustomIssueText(ci));
		}
	}

	return parts.length ? parts.join('\n\n') : undefined;
}

async function loadClaimedCampaignForCandidate(
	candidate: CandidacyItem,
): Promise<FindByRaceIdResponse | null> {
	const raceId = candidate.Race?.brHashId;
	if (!raceId || !candidate.firstName || !candidate.lastName) {
		return null;
	}

	return findCampaignByRace({
		raceId,
		firstName: candidate.firstName,
		lastName: candidate.lastName,
	});
}

export default async function Page({
	params,
}: {
	params: Promise<{ slug: string[] }>;
}) {
	const { slug: slugParts } = await params;
	if (!slugParts || slugParts.length < 2) {
		notFound();
	}
	const slug = slugParts.join('/');

	// Takedown gate for the hero and the preview image below; independent of the
	// candidate read, so it starts first and is awaited where the overrides are built.
	const removedPersonIdsPromise = getRemovedPersonIds();

	const candidate = await getCandidateBySlug({ slug });
	if (!candidate) {
		notFound();
	}

	// The public /people/<slug> profile is the single canonical home for a person,
	// so migrate the legacy /candidate URL there whenever a person page exists at
	// all — claimed, unclaimed programmatic, or removed — not just claimed ones.
	// This preserves link equity per the SEO migration plan. permanentRedirect
	// emits a 308 (a permanent redirect, treated by search engines like a 301 and
	// matching this app's redirect convention in middleware.ts); the /people page
	// self-references its own canonical.
	//
	// Gated OFF by default: a 308 is cached by browsers/crawlers, so we only flip
	// ENABLE_CANDIDATE_PEOPLE_REDIRECT=true once /people is verified end-to-end on
	// real data. Until then /candidate keeps rendering its own page unchanged.
	if (candidatePeopleRedirectEnabled && candidate.personId) {
		const person = await loadPersonProfile(candidate.personId);
		if (person) {
			permanentRedirect(`/people/${person.canonicalSlug}`);
		}
	}

	const claimed = await loadClaimedCampaignForCandidate(candidate);

	const sectionOverrides = buildSectionOverrides(
		candidate,
		claimed,
		await resolveRaceElectionHrefs(candidate.Race?.slug, candidate.Race?.positionLevel),
		await removedPersonIdsPromise,
	);

	const candidateName = [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') || 'Candidate';

	return renderElectionTemplatePage({
		context: {
			templateType: 'candidateProfile',
			candidateSlug: slug,
		},
		sectionOverrides,
		tokens: buildProfileTokens({
			candidateName,
			officeName: candidate.positionName ?? 'Office',
		}),
	});
}

export async function generateMetadata({
	params,
}: {
	params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
	const { slug: slugParts } = await params;
	if (!slugParts || slugParts.length < 2) {
		return { title: `Candidate Not Found | ${SITE_NAME}` };
	}
	const slug = slugParts.join('/');

	const candidate = await getCandidateBySlug({
		slug,
		includeStances: false,
		includeRace: true,
	});

	if (!candidate) {
		return { title: `Candidate Not Found | ${SITE_NAME}` };
	}

	const removedPersonIdsPromise = getRemovedPersonIds();
	const claimed = await loadClaimedCampaignForCandidate(candidate);
	const candidateName = [candidate.firstName, candidate.lastName].filter(Boolean).join(' ') || 'Candidate';
	const positionName = candidate.positionName ?? 'Office';
	const profileImageUrl =
		candidateAvatarUrl(candidate.personId, candidate.image, claimed?.avatar, await removedPersonIdsPromise) ?? undefined;

	return {
		title: `${candidateName} for ${positionName} | ${SITE_NAME}`,
		description:
			resolveProfileAboutText(candidate.about, claimed) ??
			`View ${candidateName}'s profile for ${positionName}.`,
		openGraph: {
			type: 'website',
			siteName: SITE_NAME,
			images: profileImageUrl ? [{ url: profileImageUrl }] : undefined,
		},
	};
}

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import {
	applyHonestLastmod,
	buildCountyLookups,
	buildRaceEntries,
	buildRaceRouteParams,
	chunkArray,
	clearPeopleSitemapCache,
	fetchPeopleSitemapEntries,
	fetchStateElectionRouteParams,
	fetchStateElectionSitemapEntries,
	findMergedCityTwinSlugs,
	getSitemapIds,
	HONEST_LASTMOD_STATES,
	MAX_URLS_PER_SITEMAP,
	normalizeName,
	peopleShardForPersonId,
	peopleShardSizeWarning,
	PEOPLE_SHARD_WARN_AT,
	PEOPLE_SITEMAP_BAND_START,
	PEOPLE_SITEMAP_SHARD_COUNT,
	PEOPLE_SITEMAP_SHARDS,
	RACE_PAGE_SIZE,
	stripCountySuffix,
	US_STATE_CODES,
	type CountyPlace,
	type CityPlace,
	type RaceEntry,
} from './sitemap-entries';
import { resetNextCacheMock, unstable_cache } from '~/testing/nextCacheMock';

describe('people sitemap shards', () => {
	const uuid = (hex8: string) => `${hex8}-1111-2222-3333-444444444444`;

	test('shards on the 8 hex chars the canonical URL ends in', () => {
		expect(peopleShardForPersonId(uuid('00000000'))).toBe(0);
		expect(peopleShardForPersonId(uuid('00000041'))).toBe(0x41 % PEOPLE_SITEMAP_SHARD_COUNT);
		// The dashes are not part of the suffix, and the suffix is lowercased, so
		// the same id in either casing has to land in the same file.
		expect(peopleShardForPersonId(uuid('AAAAAAAA'))).toBe(peopleShardForPersonId(uuid('aaaaaaaa')));
	});

	test('every shard is in range, and an unparseable id still gets one', () => {
		for (const hex of ['ffffffff', '0000000f', 'deadbeef', 'b30c2996']) {
			const shard = peopleShardForPersonId(uuid(hex));
			expect(shard).toBeGreaterThanOrEqual(0);
			expect(shard).toBeLessThan(PEOPLE_SITEMAP_SHARD_COUNT);
		}
		// Not a throw and not -1: a person with no shard is a person with no
		// sitemap entry, which is the one outcome this band must never produce.
		expect(peopleShardForPersonId('')).toBe(0);
		expect(peopleShardForPersonId('----')).toBe(0);
	});

	/**
	 * The point of the whole scheme. Alphabetical shards put 71,025 URLs in `j`,
	 * over the protocol's 50,000 ceiling, because first names cluster on a few
	 * letters. Ids do not cluster, so this asserts the property that replaced
	 * the letter — an even split — rather than re-asserting today's corpus size.
	 */
	test('spreads ids evenly enough to stay under the 50k ceiling', () => {
		const counts = new Array<number>(PEOPLE_SITEMAP_SHARD_COUNT).fill(0);
		const sample = 64_000;
		for (let i = 0; i < sample; i++) {
			// Walks the suffix space rather than sampling it, so the test is
			// deterministic and still covers every low-bit pattern.
			const hex = (i * 2654435761 % 0x100000000).toString(16).padStart(8, '0');
			const shard = peopleShardForPersonId(uuid(hex));
			counts[shard] = (counts[shard] ?? 0) + 1;
		}
		const mean = sample / PEOPLE_SITEMAP_SHARD_COUNT;
		expect(Math.max(...counts)).toBeLessThan(mean * 1.2);
		expect(Math.min(...counts)).toBeGreaterThan(mean * 0.8);
	});

	// The candidate band used to sit between the state elections and the people
	// band. Retiring it moved the people band down by one state-band's width; if
	// this drifts from src/app/sitemap.ts's arithmetic the shards silently serve
	// each other's content.
	test('the shard list runs 0..N-1 straight after the state band', () => {
		expect(PEOPLE_SITEMAP_SHARDS).toHaveLength(PEOPLE_SITEMAP_SHARD_COUNT);
		expect([...PEOPLE_SITEMAP_SHARDS]).toEqual([...Array(PEOPLE_SITEMAP_SHARD_COUNT).keys()]);
		expect(PEOPLE_SITEMAP_BAND_START).toBe(1 + US_STATE_CODES.length);
	});

	test('getSitemapIds includes main + the state band + the people band, contiguously', () => {
		const ids = getSitemapIds().map((i) => i.id);
		const expectedLength = 1 + US_STATE_CODES.length + PEOPLE_SITEMAP_SHARDS.length;
		expect(ids).toHaveLength(expectedLength);
		// The set is a contiguous 0..last with no gaps or dupes.
		expect([...ids].sort((a, b) => a - b)).toEqual([...Array(expectedLength).keys()]);
	});
});

describe('peopleShardSizeWarning', () => {
	test('stays quiet while a shard has room', () => {
		expect(peopleShardSizeWarning(0, 0)).toBeNull();
		expect(peopleShardSizeWarning(9, 7_658)).toBeNull();
		expect(peopleShardSizeWarning(9, PEOPLE_SHARD_WARN_AT)).toBeNull();
	});

	/**
	 * The band grows with the upstream person table, so the day it outgrows the
	 * shard count arrives with no code change behind it. This warning is the only
	 * signal that fires on its own before a crawler meets an over-size file, and
	 * it has to fire with room to spare, not at the ceiling itself.
	 */
	test('warns past 80% of the ceiling, while a fifth of the file is still spare', () => {
		expect(PEOPLE_SHARD_WARN_AT).toBe(40_000);
		const warning = peopleShardSizeWarning(9, PEOPLE_SHARD_WARN_AT + 1);
		expect(warning).toContain('shard 9');
		expect(warning).toContain('40001');
		// Names the fix, because whoever reads this log line will not have this
		// file open and the remedy is one constant.
		expect(warning).toContain('PEOPLE_SITEMAP_SHARD_COUNT');
	});

	test('the 50k ceiling itself is the protocol number, not a local guess', () => {
		expect(MAX_URLS_PER_SITEMAP).toBe(50_000);
	});
});

describe('fetchPeopleSitemapEntries', () => {
	const originalFetch = globalThis.fetch;
	const base = 'https://goodparty.org';
	const aliceId = 'aaaaaaaa-1111-2222-3333-444444444444';
	const bobId = 'bbbbbbbb-1111-2222-3333-444444444444';
	const carolId = 'cccccccc-1111-2222-3333-444444444444';

	/**
	 * These three fixtures used to be isolated from each other by the first
	 * letter of their slug. Shards are keyed on the id now, so the isolation has
	 * to be read off the id — the three land in shards 42, 59 and 12, which is
	 * what keeps "alice's shard" a meaningful assertion.
	 */
	const shardOf = peopleShardForPersonId;

	type MockPerson = { id: string; slug: string; state: string | null };

	/**
	 * A row on the candidacy / officeholder feeds. The bare-string form is a row
	 * that names an office, which is the ordinary case; the object form exists to
	 * model the rows that carry a personId and nothing else — the shape behind
	 * the flagged near-duplicate pages.
	 */
	type MockLink = string | { personId: string; positionName?: string | null; officeTitle?: string | null };

	function linkRow(link: MockLink): {
		personId: string;
		positionName: string | null;
		officeTitle: string | null;
	} {
		if (typeof link === 'string') {
			return { personId: link, positionName: 'Mayor', officeTitle: null };
		}
		return {
			personId: link.personId,
			positionName: link.positionName ?? null,
			officeTitle: link.officeTitle ?? null,
		};
	}

	/**
	 * Stands in for the four upstream feeds the band reads. `state: null` models
	 * the ~8% of the real table that no `?state=` sweep can reach, which is the
	 * whole reason the candidacy/officeholder union exists.
	 */
	function mockUpstream(opts: {
		persons: MockPerson[];
		candidacies?: Record<string, MockLink[]>;
		officeholders?: Record<string, MockLink[]>;
		published?: { personId: string; updatedAt?: string }[];
		unlisted?: { personId: string }[];
		unlistedStatus?: number;
		failPersonsForState?: string;
	}): string[] {
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const raw = String(input);
			urls.push(raw);
			const url = new URL(raw);
			const json = (body: unknown) =>
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});

			if (url.pathname.endsWith('/public-person-profiles/published')) {
				return json(opts.published ?? []);
			}
			if (url.pathname.endsWith('/public-person-profiles/unlisted')) {
				if (opts.unlistedStatus) return new Response('nope', { status: opts.unlistedStatus });
				return json(opts.unlisted ?? []);
			}
			if (url.pathname.endsWith('/v1/elections/persons')) {
				if (
					opts.failPersonsForState &&
					url.searchParams.get('state') === opts.failPersonsForState
				) {
					return new Response('boom', { status: 503 });
				}
				const ids = url.searchParams.get('ids');
				const matches = ids
					? ((): MockPerson[] => {
							const want = new Set(ids.split(','));
							return opts.persons.filter((p) => want.has(p.id));
						})()
					: opts.persons.filter((p) => p.state === url.searchParams.get('state'));
				return json(matches.map(({ id, slug }) => ({ id, slug })));
			}
			if (url.pathname.endsWith('/v1/elections/candidacies')) {
				const state = url.searchParams.get('state') ?? '';
				return json((opts.candidacies?.[state] ?? []).map(linkRow));
			}
			if (url.pathname.endsWith('/v1/elections/officeholders')) {
				const state = url.searchParams.get('state') ?? '';
				return json((opts.officeholders?.[state] ?? []).map(linkRow));
			}
			return json([]);
		}) as typeof fetch;
		return urls;
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
		clearPeopleSitemapCache();
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
		clearPeopleSitemapCache();
	});

	// The band's whole purpose after the /candidate retirement: an unclaimed
	// programmatic page is the destination now, so it has to be listed even
	// though gp-api knows nothing about it.
	test('lists people who have never been claimed', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			candidacies: { WY: [aliceId] },
		});

		const entries = await fetchPeopleSitemapEntries(base, shardOf(aliceId));

		expect(entries.map((e) => e.url)).toEqual([`${base}/people/alice-smith-aaaaaaaa`]);
	});

	test('recovers people no state sweep can see, via the candidacy and officeholder feeds', async () => {
		mockUpstream({
			persons: [
				{ id: aliceId, slug: 'alice-smith', state: 'WY' },
				{ id: bobId, slug: 'bob-jones', state: null },
				{ id: carolId, slug: 'carol-diaz', state: null },
			],
			candidacies: { WY: [aliceId, bobId] },
			officeholders: { MT: [carolId] },
		});

		const urls = await Promise.all([
			fetchPeopleSitemapEntries(base, shardOf(aliceId)),
			fetchPeopleSitemapEntries(base, shardOf(bobId)),
			fetchPeopleSitemapEntries(base, shardOf(carolId)),
		]);

		expect(urls.flat().map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
			`${base}/people/bob-jones-bbbbbbbb`,
			`${base}/people/carol-diaz-cccccccc`,
		]);
	});

	// election-api advertises a 500-id cap on `?ids=`, but the gateway 414s on the
	// ~19.5KB query string that many uuids produce, so the real ceiling is the
	// request line, not the documented count. Batching to the advertised cap
	// silently dropped every recovered person until this was measured against the
	// live API.
	test('keeps each ids lookup under the request-line limit', async () => {
		const many = Array.from(
			{ length: 400 },
			(_, i) => `${i.toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`,
		);
		const urls = mockUpstream({
			persons: many.map((id) => ({ id, slug: `zed-${id.slice(0, 8)}`, state: null })),
			candidacies: { WY: many },
		});

		// These 400 ids walk the suffix space, so they land in 400 different
		// shards; the corpus-wide call is the one that can see them all.
		const entries = await fetchPeopleSitemapEntries(base);

		expect(entries).toHaveLength(many.length);
		const idCalls = urls.filter((u) => u.includes('ids='));
		expect(idCalls.length).toBeGreaterThan(1);
		for (const url of idCalls) expect(url.length).toBeLessThan(8000);
	});
	test('resolves the recovered ids through the batch filter, not one call each', async () => {
		const urls = mockUpstream({
			persons: [
				{ id: bobId, slug: 'bob-jones', state: null },
				{ id: carolId, slug: 'carol-diaz', state: null },
			],
			candidacies: { WY: [bobId, carolId] },
		});

		await fetchPeopleSitemapEntries(base, shardOf(bobId));

		const idCalls = urls.filter((u) => u.includes('ids='));
		expect(idCalls).toHaveLength(1);
		expect(decodeURIComponent(idCalls[0]!)).toContain(`${bobId},${carolId}`);
	});

	// gp-api folds two cases into this feed: a privacy removal (page renders
	// noindex) and an owner-deleted profile (gp-api 410s, so the page 404s). The
	// band cares only that neither URL should reach a crawler, so it is one set.
	test('omits people gp-api reports as unlistable', async () => {
		mockUpstream({
			persons: [
				{ id: aliceId, slug: 'alice-smith', state: 'WY' },
				{ id: bobId, slug: 'bob-jones', state: 'WY' },
			],
			candidacies: { WY: [aliceId, bobId] },
			unlisted: [{ personId: bobId }],
		});

		const [aShard, bShard] = await Promise.all([
			fetchPeopleSitemapEntries(base, shardOf(aliceId)),
			fetchPeopleSitemapEntries(base, shardOf(bobId)),
		]);

		expect(aShard.map((e) => e.url)).toEqual([`${base}/people/alice-smith-aaaaaaaa`]);
		expect(bShard).toEqual([]);
	});

	test('matches unlisted ids case-insensitively, since the id is a uuid from another service', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			candidacies: { WY: [aliceId] },
			unlisted: [{ personId: aliceId.toUpperCase() }],
		});

		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
	});

	test('a claimed page carries its publish date and outranks an unclaimed one', async () => {
		mockUpstream({
			persons: [
				{ id: aliceId, slug: 'alice-smith', state: 'WY' },
				{ id: bobId, slug: 'bob-jones', state: 'WY' },
			],
			candidacies: { WY: [bobId] },
			published: [{ personId: aliceId, updatedAt: '2026-01-15T00:00:00.000Z' }],
		});

		const [claimed] = await fetchPeopleSitemapEntries(base, shardOf(aliceId));
		const [unclaimed] = await fetchPeopleSitemapEntries(base, shardOf(bobId));

		expect(claimed).toMatchObject({ priority: 0.7, lastModified: '2026-01-15' });
		expect(unclaimed).toMatchObject({ priority: 0.5 });
		// Not merely absent-ish: stamping today on a page nobody has touched would
		// tell crawlers the entire unclaimed corpus changes every rebuild.
		expect(unclaimed).not.toHaveProperty('lastModified');
	});

	test('concurrent shards share one sweep instead of each re-walking the table', async () => {
		const urls = mockUpstream({
			persons: [
				{ id: aliceId, slug: 'alice-smith', state: 'WY' },
				{ id: bobId, slug: 'bob-jones', state: 'WY' },
			],
		});

		await Promise.all([
			fetchPeopleSitemapEntries(base, shardOf(aliceId)),
			fetchPeopleSitemapEntries(base, shardOf(bobId)),
		]);

		expect(urls.filter((u) => u.includes('public-person-profiles/published'))).toHaveLength(1);
		expect(urls.filter((u) => u.includes('state=WY') && u.includes('/v1/elections/persons'))).toHaveLength(
			1,
		);
	});

	// The in-flight promise clears once it settles, so an upstream that was empty
	// (or failing) at build time must not pin the band empty for the process.
	test('an empty sweep is not cached for the life of the process', async () => {
		mockUpstream({ persons: [] });
		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);

		clearPeopleSitemapCache();
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			candidacies: { WY: [aliceId] },
		});

		expect((await fetchPeopleSitemapEntries(base, shardOf(aliceId))).map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
		]);
	});

	test('sends the service token on the gp-api published and unlisted reads, without the fetch cache', async () => {
		const originalToken = process.env['GP_API_SERVICE_TOKEN'];
		process.env['GP_API_SERVICE_TOKEN'] = 'service-token';
		try {
			mockUpstream({ persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }] });
			const upstream = globalThis.fetch;
			const gpApiCalls: { path: string; init?: RequestInit }[] = [];
			globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
				const path = new URL(String(input)).pathname;
				if (path.includes('/public-person-profiles/')) gpApiCalls.push({ path, init });
				return upstream(input, init);
			}) as typeof fetch;

			await fetchPeopleSitemapEntries(base, shardOf(aliceId));

			expect(gpApiCalls.map((c) => c.path).sort()).toEqual([
				'/v1/public-person-profiles/published',
				'/v1/public-person-profiles/unlisted',
			]);
			for (const call of gpApiCalls) {
				expect(new Headers(call.init?.headers).get('authorization')).toBe('Bearer service-token');
				expect(call.init?.cache).toBe('no-store');
			}
		} finally {
			if (originalToken === undefined) delete process.env['GP_API_SERVICE_TOKEN'];
			else process.env['GP_API_SERVICE_TOKEN'] = originalToken;
		}
	});

	test('caches the gp-api published and unlisted reads by URL under the sitemap tag', async () => {
		const originalRuntime = process.env['NEXT_RUNTIME'];
		process.env['NEXT_RUNTIME'] = 'nodejs';
		resetNextCacheMock();
		try {
			mockUpstream({ persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }] });

			await fetchPeopleSitemapEntries(base, shardOf(aliceId));

			const gpApiCacheCalls = unstable_cache.mock.calls.filter(([, keyParts]) => (keyParts as string[])[0] === 'gp-api-json');
			expect(gpApiCacheCalls.map(([, keyParts]) => new URL((keyParts as string[])[1]!).pathname).sort()).toEqual([
				'/v1/public-person-profiles/published',
				'/v1/public-person-profiles/unlisted',
			]);
			for (const [, , options] of gpApiCacheCalls) expect(options).toEqual({ revalidate: 3600, tags: ['people-sitemap'] });
		} finally {
			if (originalRuntime === undefined) delete process.env['NEXT_RUNTIME'];
			else process.env['NEXT_RUNTIME'] = originalRuntime;
		}
	});

	// Both of the following cover the same class of bug: an upstream that answers
	// "nothing" on failure is indistinguishable from one that answers "no rows",
	// and for these two inputs the wrong answer is silent and shipped.

	test('a failed state sweep rejects rather than publishing a partial corpus', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			failPersonsForState: 'CA',
		});

		await expect(fetchPeopleSitemapEntries(base, shardOf(aliceId))).rejects.toThrow();
	});

	// A rolling deploy where gp-api has not yet shipped the endpoint 404s here.
	// Failing open would advertise every person who asked to be delisted.
	test('an unavailable exclusion list rejects rather than listing everyone', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			unlistedStatus: 404,
		});

		await expect(fetchPeopleSitemapEntries(base, shardOf(aliceId))).rejects.toThrow();
	});

	// The band must not stay broken after a blip: the module slot has to clear on
	// the rejected load too, or the first failure pins every later shard.
	test('recovers on the next call after a failure', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			unlistedStatus: 503,
		});
		await expect(fetchPeopleSitemapEntries(base, shardOf(aliceId))).rejects.toThrow();

		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			candidacies: { WY: [aliceId] },
		});

		expect((await fetchPeopleSitemapEntries(base, shardOf(aliceId))).map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
		]);
	});

	// The GSC "Duplicate, Google chose different canonical than user" cohort: the
	// page renders noindex because it has nothing on it, so advertising it would
	// only swap that report for "Submitted URL marked noindex".
	test('omits a person whose civics feeds name no office', async () => {
		mockUpstream({
			persons: [
				{ id: aliceId, slug: 'alice-smith', state: 'WY' },
				{ id: bobId, slug: 'bob-jones', state: 'WY' },
			],
			candidacies: { WY: [aliceId, { personId: bobId, positionName: null }] },
		});

		const [aShard, bShard] = await Promise.all([
			fetchPeopleSitemapEntries(base, shardOf(aliceId)),
			fetchPeopleSitemapEntries(base, shardOf(bobId)),
		]);

		expect(aShard.map((e) => e.url)).toEqual([`${base}/people/alice-smith-aaaaaaaa`]);
		expect(bShard).toEqual([]);
	});

	// A person reachable only by the state sweep has no candidacy or officeholder
	// row at all, so there is no office to render and nothing to index.
	test('omits a person who appears on no civics feed at all', async () => {
		mockUpstream({ persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }] });

		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
	});

	test('an officeholder row that carries only officeTitle still counts as an office', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			officeholders: { WY: [{ personId: aliceId, officeTitle: 'City Council' }] },
		});

		expect((await fetchPeopleSitemapEntries(base, shardOf(aliceId))).map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
		]);
	});

	// Blank-but-present is the same absence as null. It is not a hypothetical:
	// the dbt mart wraps office_title in nullif(x, '') because "the S3 feed uses
	// '' (not null) for absent values", and leaves position_name alone. Both
	// sides of the decision route these through the same `hasText`, so the
	// renderer reads a blank the same way.
	for (const blank of ['', '   ']) {
		test(`treats a ${blank === '' ? 'empty' : 'whitespace-only'} position name as no office`, async () => {
			mockUpstream({
				persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
				candidacies: { WY: [{ personId: aliceId, positionName: blank }] },
			});

			expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
		});
	}

	/**
	 * Pins the two column projections, because a name election-api does not know
	 * is not a soft failure: its query schemas are `.strict()` and validate
	 * `columns` against an allow-list built from the Prisma scalar-field enum, so
	 * a typo is a 400, and `fetchElectionJsonOrThrow` turns that into a failed
	 * shard rather than a partial sitemap. Asserting the request here is what
	 * makes the projection reviewable against those schemas without a token.
	 */
	test('projects only the columns the thinness signal needs', async () => {
		const urls = mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			candidacies: { WY: [aliceId] },
		});
		await fetchPeopleSitemapEntries(base, shardOf(aliceId));

		const columnsFor = (path: string): Set<string> =>
			new Set(
				urls
					.filter((u) => new URL(u).pathname.endsWith(path))
					.map((u) => new URL(u).searchParams.get('columns') ?? ''),
			);

		expect(columnsFor('/v1/elections/candidacies')).toEqual(new Set(['personId,positionName']));
		expect(columnsFor('/v1/elections/officeholders')).toEqual(
			new Set(['personId,positionName,officeTitle']),
		);
		expect(columnsFor('/v1/elections/persons')).toEqual(new Set(['id,slug']));
	});

	// The one case where the sitemap must not apply the office test: an owner who
	// claimed and published gets an indexable page regardless of the spine, so
	// dropping it here would hide the only pages with authored content.
	test('keeps a claimed person who has no office on any feed', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			published: [{ personId: aliceId, updatedAt: '2026-01-15T00:00:00.000Z' }],
		});

		expect((await fetchPeopleSitemapEntries(base, shardOf(aliceId))).map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
		]);
	});

	/**
	 * The cohort behind that exemption is exactly the one no sweep can see.
	 *
	 * `Person.state` holds a spelled-out `Minnesota` for rows the ETL creates
	 * from a gp-api account rather than from BallotReady — 24,619 of them, and
	 * none with a candidacy or office term. So `?state=MN` misses them and the
	 * linked-feed union has nothing to recover them with. Unpublished that is
	 * correct; published it silently dropped the page, which is the one
	 * direction this band is not allowed to take. Four live profiles were in
	 * that state when this was written.
	 */
	test('lists a published person no state sweep and no civics feed can reach', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'Minnesota' }],
			published: [{ personId: aliceId, updatedAt: '2026-01-15T00:00:00.000Z' }],
		});

		expect((await fetchPeopleSitemapEntries(base, shardOf(aliceId))).map((e) => e.url)).toEqual([
			`${base}/people/alice-smith-aaaaaaaa`,
		]);
	});

	test('resolves the seeded published ids through the batch filter, not one call each', async () => {
		const urls = mockUpstream({
			persons: [
				{ id: bobId, slug: 'bob-jones', state: 'Oklahoma' },
				{ id: carolId, slug: 'carol-diaz', state: 'Tennessee' },
			],
			published: [{ personId: bobId }, { personId: carolId }],
		});

		await fetchPeopleSitemapEntries(base, shardOf(bobId));

		const idCalls = urls.filter((u) => u.includes('ids='));
		expect(idCalls).toHaveLength(1);
		expect(decodeURIComponent(idCalls[0]!)).toContain(`${bobId},${carolId}`);
	});

	test('does not re-request a published person the sweep already returned', async () => {
		const urls = mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'WY' }],
			published: [{ personId: aliceId }],
		});

		await fetchPeopleSitemapEntries(base, shardOf(aliceId));

		expect(urls.filter((u) => u.includes('ids='))).toEqual([]);
	});

	// Seeding cannot invent a page: gp-api can hold a profile for a personId the
	// spine has no row for, and without a slug there is no URL to advertise.
	test('ignores a published id the spine does not know', async () => {
		mockUpstream({
			persons: [],
			published: [{ personId: aliceId }],
		});

		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
	});

	// Seeding must not outrank the exclusion list: publish-then-request-removal
	// would otherwise advertise a page the owner asked us to take down.
	test('still omits a seeded person who is also unlisted', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: 'alice-smith', state: 'Minnesota' }],
			published: [{ personId: aliceId }],
			unlisted: [{ personId: aliceId }],
		});

		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
	});

	/**
	 * The safety property behind the whole re-shard: splitting the band differently
	 * is only safe if it is a partition. Every URL the unsharded corpus lists has
	 * to appear in exactly one shard — not zero (a page silently dropped from the
	 * sitemap) and not two (a duplicate across files).
	 */
	test('the shards partition the corpus: every URL in exactly one file', async () => {
		const many = Array.from(
			{ length: 400 },
			(_, i) => `${(i * 7919).toString(16).padStart(8, '0')}-1111-2222-3333-444444444444`,
		);
		mockUpstream({
			persons: many.map((id) => ({ id, slug: `person-${id.slice(0, 8)}`, state: null })),
			candidacies: { WY: many },
		});

		const whole = (await fetchPeopleSitemapEntries(base)).map((e) => e.url);
		const perShard = await Promise.all(
			PEOPLE_SITEMAP_SHARDS.map(async (shard) => fetchPeopleSitemapEntries(base, shard)),
		);
		const sharded = perShard.flat().map((e) => e.url);

		expect(whole).toHaveLength(many.length);
		expect(sharded).toHaveLength(whole.length);
		expect([...sharded].sort()).toEqual([...whole].sort());
	});

	test('skips a person with no slug, since there is no URL to point at', async () => {
		mockUpstream({
			persons: [{ id: aliceId, slug: '', state: 'WY' }],
		});

		expect(await fetchPeopleSitemapEntries(base, shardOf(aliceId))).toEqual([]);
	});
});

describe('chunkArray', () => {
	test('returns a single chunk when input is smaller than the size', () => {
		expect(chunkArray([1, 2, 3], 500)).toEqual([[1, 2, 3]]);
	});

	test('returns an empty array for empty input', () => {
		expect(chunkArray([], 500)).toEqual([]);
	});

	test('splits into batches of at most `size` (generic batching helper)', () => {
		const ids = Array.from({ length: 1201 }, (_, i) => i);
		const batches = chunkArray(ids, 500);
		expect(batches.map((b) => b.length)).toEqual([500, 500, 201]);
		// No id is dropped and order is preserved.
		expect(batches.flat()).toEqual(ids);
	});

	test('handles an exact multiple of the size', () => {
		const ids = Array.from({ length: 1000 }, (_, i) => i);
		expect(chunkArray(ids, 500).map((b) => b.length)).toEqual([500, 500]);
	});

	test('throws when size is not positive', () => {
		expect(() => chunkArray([1], 0)).toThrow();
	});
});

describe('normalizeName', () => {
	test('lowercases and strips whitespace', () => {
		expect(normalizeName('Maricopa County')).toBe('maricopacounty');
	});

	test('strips periods, apostrophes, and hyphens', () => {
		expect(normalizeName("St. Mary's")).toBe('stmarys');
		expect(normalizeName('Yukon-Koyukuk')).toBe('yukonkoyukuk');
	});

	test('returns empty string for empty input', () => {
		expect(normalizeName('')).toBe('');
	});
});

describe('stripCountySuffix (sitemap-entries)', () => {
	test.each([
		['Maricopa County', 'Maricopa'],
		['Jefferson Parish', 'Jefferson'],
		['Fairbanks North Star Borough', 'Fairbanks North Star'],
		['Yukon-Koyukuk Census Area', 'Yukon-Koyukuk'],
		['Juneau City and Borough', 'Juneau'],
		['San Francisco City and County', 'San Francisco'],
	])('strips suffix from "%s"', (input, expected) => {
		expect(stripCountySuffix(input)).toBe(expected);
	});

	test('returns name unchanged when no suffix', () => {
		expect(stripCountySuffix('Buckeye')).toBe('Buckeye');
	});
});

describe('buildCountyLookups', () => {
	function countyPlace(slug: string, name: string): CountyPlace {
		return { slug, name, mtfcc: 'G4020' };
	}

	function cityPlace(slug: string, countyName: string): CityPlace {
		return { slug, countyName };
	}

	test('maps city to county when countyName includes "County" suffix', () => {
		const places = [countyPlace('az/maricopa-county', 'Maricopa County')];
		const cities = [cityPlace('az/buckeye', 'Maricopa County')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('az/buckeye')).toBe('az/maricopa-county');
	});

	test('maps city to county when countyName omits suffix', () => {
		const places = [countyPlace('az/maricopa-county', 'Maricopa County')];
		const cities = [cityPlace('az/buckeye', 'Maricopa')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('az/buckeye')).toBe('az/maricopa-county');
	});

	test('maps city to county with Parish suffix', () => {
		const places = [countyPlace('la/jefferson-parish', 'Jefferson Parish')];
		const cities = [cityPlace('la/kenner', 'Jefferson Parish')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('la/kenner')).toBe('la/jefferson-parish');
	});

	test('maps city to county with Borough suffix', () => {
		const places = [countyPlace('ak/fairbanks-north-star-borough', 'Fairbanks North Star Borough')];
		const cities = [cityPlace('ak/fairbanks', 'Fairbanks North Star Borough')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('ak/fairbanks')).toBe('ak/fairbanks-north-star-borough');
	});

	test('maps city to county with Census Area suffix', () => {
		const places = [countyPlace('ak/yukon-koyukuk-census-area', 'Yukon-Koyukuk Census Area')];
		const cities = [cityPlace('ak/galena', 'Yukon-Koyukuk Census Area')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('ak/galena')).toBe('ak/yukon-koyukuk-census-area');
	});

	test('maps city to county with City and Borough suffix', () => {
		const places = [countyPlace('ak/juneau-city-and-borough', 'Juneau City and Borough')];
		const cities = [cityPlace('ak/downtown-juneau', 'Juneau City and Borough')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('ak/downtown-juneau')).toBe('ak/juneau-city-and-borough');
	});

	test('maps multiple cities to the same county', () => {
		const places = [countyPlace('az/maricopa-county', 'Maricopa County')];
		const cities = [
			cityPlace('az/buckeye', 'Maricopa County'),
			cityPlace('az/phoenix', 'Maricopa County'),
			cityPlace('az/tempe', 'Maricopa County'),
		];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('az/buckeye')).toBe('az/maricopa-county');
		expect(citySlugToCountySlug.get('az/phoenix')).toBe('az/maricopa-county');
		expect(citySlugToCountySlug.get('az/tempe')).toBe('az/maricopa-county');
	});

	test('maps cities across multiple counties', () => {
		const places = [
			countyPlace('az/maricopa-county', 'Maricopa County'),
			countyPlace('az/pima-county', 'Pima County'),
		];
		const cities = [
			cityPlace('az/buckeye', 'Maricopa County'),
			cityPlace('az/tucson', 'Pima County'),
		];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.get('az/buckeye')).toBe('az/maricopa-county');
		expect(citySlugToCountySlug.get('az/tucson')).toBe('az/pima-county');
	});

	test('skips city when countyName does not match any county place', () => {
		const places = [countyPlace('az/maricopa-county', 'Maricopa County')];
		const cities = [cityPlace('az/buckeye', 'Nonexistent County')];

		const { citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(citySlugToCountySlug.has('az/buckeye')).toBe(false);
	});

	test('skips places without G4020 mtfcc', () => {
		const places: CountyPlace[] = [
			{ slug: 'az/phoenix', name: 'Phoenix', mtfcc: 'G4110' },
		];
		const cities = [cityPlace('az/tempe', 'Phoenix')];

		const { countyNameToSlug, citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(countyNameToSlug.size).toBe(0);
		expect(citySlugToCountySlug.size).toBe(0);
	});

	test('skips entries with missing slug or name', () => {
		const places: CountyPlace[] = [
			{ slug: undefined, name: 'Maricopa County', mtfcc: 'G4020' },
			{ slug: 'az/pima-county', name: undefined, mtfcc: 'G4020' },
		];
		const cities: CityPlace[] = [
			{ slug: undefined, countyName: 'Maricopa County' },
			{ slug: 'az/tucson', countyName: undefined },
		];

		const { countyNameToSlug, citySlugToCountySlug } = buildCountyLookups(places, cities);

		expect(countyNameToSlug.size).toBe(0);
		expect(citySlugToCountySlug.size).toBe(0);
	});

	test('handles empty arrays', () => {
		const { countyNameToSlug, citySlugToCountySlug } = buildCountyLookups([], []);

		expect(countyNameToSlug.size).toBe(0);
		expect(citySlugToCountySlug.size).toBe(0);
	});

	test('countyNameToSlug keys are normalized (lowercase, no punctuation)', () => {
		const places = [
			countyPlace('ak/yukon-koyukuk-census-area', 'Yukon-Koyukuk Census Area'),
			countyPlace('la/st-marys-parish', "St. Mary's Parish"),
		];

		const { countyNameToSlug } = buildCountyLookups(places, []);

		expect(countyNameToSlug.has('yukonkoyukuk')).toBe(true);
		expect(countyNameToSlug.has('stmarys')).toBe(true);
	});
});

describe('findMergedCityTwinSlugs', () => {
	const city: CityPlace = { slug: 'mn/elba', countyName: 'Winona', name: 'Elba', mtfcc: 'G4110' };
	const twin: CityPlace = { slug: 'mn/winona-county/elba-city', countyName: 'Winona', name: 'Elba city', mtfcc: 'G4040' };

	test('merges a twin that holds only city or district offices', () => {
		const races: RaceEntry[] = [{ slug: 'mn/winona-county/elba-city/healthcare-district-board-hospital-district-board', positionLevel: 'LOCAL' }];
		expect([...findMergedCityTwinSlugs([city, twin], races)]).toEqual(['mn/winona-county/elba-city']);
	});

	// Elba Township's offices sit on the Elba city twin upstream. They belong to a
	// different government, so the twin keeps its page rather than joining the city.
	test('keeps a twin that holds a township office', () => {
		const races: RaceEntry[] = [{ slug: 'mn/winona-county/elba-city/township-clerk', positionLevel: 'LOCAL' }];
		expect(findMergedCityTwinSlugs([city, twin], races).size).toBe(0);
	});

	test('ignores township offices of other places', () => {
		const races: RaceEntry[] = [{ slug: 'mn/winona-county/elba-city-north/township-clerk', positionLevel: 'TOWNSHIP' }];
		expect([...findMergedCityTwinSlugs([city, twin], races)]).toEqual(['mn/winona-county/elba-city']);
	});
});

describe('findMergedCityTwinSlugs: Connecticut town twins', () => {
	const city: CityPlace = { slug: 'ct/waterbury', countyName: 'Naugatuck Valley', name: 'Waterbury', mtfcc: 'G4110' };
	const twin: CityPlace = { slug: 'ct/new-haven-county/waterbury-town', countyName: 'Naugatuck Valley', name: 'Waterbury Town', mtfcc: 'G4040' };

	test('folds a town that holds only its town clerk', () => {
		const races: RaceEntry[] = [{ slug: 'ct/new-haven-county/waterbury-town/town-clerk-as-separate-from-city-clerk-ct-only', positionLevel: 'CITY' }];
		expect([...findMergedCityTwinSlugs([city, twin], races)]).toEqual(['ct/new-haven-county/waterbury-town']);
	});

	test('keeps a town that holds any other office, or none', () => {
		const races: RaceEntry[] = [
			{ slug: 'ct/new-haven-county/waterbury-town/town-clerk-as-separate-from-city-clerk-ct-only', positionLevel: 'CITY' },
			{ slug: 'ct/new-haven-county/waterbury-town/city-legislature', positionLevel: 'CITY' },
		];
		expect(findMergedCityTwinSlugs([city, twin], races).size).toBe(0);
		expect(findMergedCityTwinSlugs([city, twin], []).size).toBe(0);
	});
});

describe('buildRaceEntries', () => {
	const BASE = 'https://goodparty.org';

	const citySlugToCountySlug = new Map([
		['az/buckeye', 'az/maricopa-county'],
		['az/phoenix', 'az/maricopa-county'],
		['la/kenner', 'la/jefferson-parish'],
	]);

	function urls(races: RaceEntry[]): string[] {
		return buildRaceEntries(races, citySlugToCountySlug, BASE).map(e => e.url);
	}

	test('CITY race emits 4-level URL with county expansion', () => {
		const result = urls([{ slug: 'az/buckeye/city-legislature', positionLevel: 'CITY' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/buckeye/position/city-legislature`,
		]);
	});

	test('LOCAL race with city slug emits 4-level URL (same as CITY)', () => {
		const result = urls([{ slug: 'az/buckeye/library-board-member', positionLevel: 'LOCAL' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/buckeye/position/library-board-member`,
		]);
	});

	test('LOCAL race with county slug emits 3-level URL (no expansion)', () => {
		const result = urls([{ slug: 'az/maricopa-county/school-board', positionLevel: 'LOCAL' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/position/school-board`,
		]);
	});

	test('COUNTY race emits 3-level URL', () => {
		const result = urls([{ slug: 'az/maricopa-county/county-sheriff', positionLevel: 'COUNTY' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/position/county-sheriff`,
		]);
	});

	test('STATE race emits 2-level URL', () => {
		const result = urls([{ slug: 'az/governor', positionLevel: 'STATE' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/position/governor`,
		]);
	});

	test('FEDERAL race emits 2-level URL', () => {
		const result = urls([{ slug: 'az/us-senate', positionLevel: 'FEDERAL' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/position/us-senate`,
		]);
	});

	test('CITY race with 3-part slug and no county mapping is skipped', () => {
		const result = urls([{ slug: 'az/unknown-city/clerk', positionLevel: 'CITY' }]);
		expect(result).toEqual([]);
	});

	test('CITY race with 4-part slug and no county mapping falls through to 4-level URL', () => {
		// e.g. city places whose slug includes the county (WI-style) won't be in the map,
		// but the URL can be emitted directly from the prefix.
		const result = urls([{ slug: 'wi/adams-county/adams-town/city-clerk', positionLevel: 'CITY' }]);
		expect(result).toEqual([
			`${BASE}/elections/wi/adams-county/adams-town/position/city-clerk`,
		]);
	});

	test('LOCAL race with 3-part slug and no county mapping falls through to 3-level URL', () => {
		const result = urls([{ slug: 'az/unknown-place/board', positionLevel: 'LOCAL' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/unknown-place/position/board`,
		]);
	});

	test('LOCAL race with 4-part slug (e.g. WI township) falls through to 4-level URL', () => {
		// WI township races have slugs like state/county/town/position because the town
		// place slug includes the county. The county is already in the prefix.
		const result = urls([{ slug: 'wi/adams-county/adams-town/township-board-head', positionLevel: 'LOCAL' }]);
		expect(result).toEqual([
			`${BASE}/elections/wi/adams-county/adams-town/position/township-board-head`,
		]);
	});

	test('race with no positionLevel falls through to generic branch', () => {
		const result = urls([{ slug: 'az/maricopa-county/assessor' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/position/assessor`,
		]);
	});

	test('skips races with no slug', () => {
		const result = urls([{ slug: undefined, positionLevel: 'STATE' }]);
		expect(result).toEqual([]);
	});

	test('skips races with empty slug', () => {
		const result = urls([{ slug: '', positionLevel: 'STATE' }]);
		expect(result).toEqual([]);
	});

	test('handles mixed race levels in a single batch', () => {
		const result = urls([
			{ slug: 'az/governor', positionLevel: 'STATE' },
			{ slug: 'az/maricopa-county/county-sheriff', positionLevel: 'COUNTY' },
			{ slug: 'az/buckeye/city-legislature', positionLevel: 'CITY' },
			{ slug: 'az/buckeye/library-board-member', positionLevel: 'LOCAL' },
			{ slug: 'az/maricopa-county/school-board', positionLevel: 'LOCAL' },
		]);
		expect(result).toEqual([
			`${BASE}/elections/az/position/governor`,
			`${BASE}/elections/az/maricopa-county/position/county-sheriff`,
			`${BASE}/elections/az/maricopa-county/buckeye/position/city-legislature`,
			`${BASE}/elections/az/maricopa-county/buckeye/position/library-board-member`,
			`${BASE}/elections/az/maricopa-county/position/school-board`,
		]);
	});

	test('case-insensitive positionLevel matching', () => {
		const result = urls([{ slug: 'az/buckeye/clerk', positionLevel: 'city' }]);
		expect(result).toEqual([
			`${BASE}/elections/az/maricopa-county/buckeye/position/clerk`,
		]);
	});

	test('OK joint city office emits 5-level subplace URL', () => {
		const okMap = new Map([['ok/binger', 'ok/caddo-county']]);
		const result = buildRaceEntries(
			[{ slug: 'ok/binger/city-clerk/treasurer-joint', positionLevel: 'CITY' }],
			okMap,
			BASE,
		).map(e => e.url);
		expect(result).toEqual([
			`${BASE}/elections/ok/caddo-county/binger/city-clerk/position/treasurer-joint`,
		]);
	});

	test('emits 4-level URL for nested LOCAL school district race', () => {
		const result = urls([
			{ slug: 'ok/choctaw/nicoma-park-schools/local-school-board', positionLevel: 'LOCAL' },
		]);
		expect(result).toEqual([
			`${BASE}/elections/ok/choctaw/nicoma-park-schools/position/local-school-board`,
		]);
	});

	test('emits 4-level URL for AK nested school district race', () => {
		const result = urls([
			{ slug: 'ak/delta/greely-school-district/local-school-board', positionLevel: 'LOCAL' },
		]);
		expect(result).toEqual([
			`${BASE}/elections/ak/delta/greely-school-district/position/local-school-board`,
		]);
	});

	test('skips PA compound county office slug', () => {
		const result = urls([
			{
				slug: 'pa/sullivan-county/county-prothonotary/register-of-wills/recorder-of-deeds/clerk-of-orphans-court/court-clerk-joint',
				positionLevel: 'COUNTY',
			},
		]);
		expect(result).toEqual([]);
	});
});

describe('buildRaceRouteParams', () => {
	const citySlugToCountySlug = new Map([
		['az/buckeye', 'az/maricopa-county'],
		['az/phoenix', 'az/maricopa-county'],
		['la/kenner', 'la/jefferson-parish'],
	]);

	function params(races: RaceEntry[]) {
		return buildRaceRouteParams(races, citySlugToCountySlug);
	}

	test('CITY race maps to cityPositionParams with county expansion', () => {
		const { cityPositionParams, statePositionParams, countyPositionParams } = params([
			{ slug: 'az/buckeye/city-legislature', positionLevel: 'CITY' },
		]);
		expect(cityPositionParams).toEqual([
			{ state: 'az', county: 'maricopa-county', city: 'buckeye', positionSlug: 'city-legislature' },
		]);
		expect(statePositionParams).toEqual([]);
		expect(countyPositionParams).toEqual([]);
	});

	test('STATE race maps to statePositionParams', () => {
		const { statePositionParams } = params([{ slug: 'az/governor', positionLevel: 'STATE' }]);
		expect(statePositionParams).toEqual([{ state: 'az', positionSlug: 'governor' }]);
	});

	test('COUNTY race maps to countyPositionParams', () => {
		const { countyPositionParams } = params([
			{ slug: 'az/maricopa-county/county-sheriff', positionLevel: 'COUNTY' },
		]);
		expect(countyPositionParams).toEqual([
			{ state: 'az', county: 'maricopa-county', positionSlug: 'county-sheriff' },
		]);
	});

	test('a place whose name has a slash maps to cityPositionParams under its last segment', () => {
		const { cityPositionParams, subplacePositionParams } = buildRaceRouteParams(
			[{ slug: 'sd/pennington-county/rainy-creek/cheyenne-township/township-clerk', positionLevel: 'LOCAL' }],
			new Map([['sd/pennington-county/rainy-creek/cheyenne-township', 'sd/pennington-county']]),
		);
		expect(cityPositionParams).toEqual([
			{ state: 'sd', county: 'pennington-county', city: 'cheyenne-township', positionSlug: 'township-clerk' },
		]);
		expect(subplacePositionParams).toEqual([]);
	});

	test('4-part CITY slug maps to cityPositionParams via generic branch', () => {
		const { cityPositionParams } = params([
			{ slug: 'wi/adams-county/adams-town/city-clerk', positionLevel: 'CITY' },
		]);
		expect(cityPositionParams).toEqual([
			{
				state: 'wi',
				county: 'adams-county',
				city: 'adams-town',
				positionSlug: 'city-clerk',
			},
		]);
	});

	test('5-part slug maps to subplacePositionParams via generic branch', () => {
		const { subplacePositionParams, cityPositionParams } = params([
			{
				slug: 'wi/adams-county/quincy-town/township-clerk/treasurer-joint',
				positionLevel: 'LOCAL',
			},
		]);
		expect(subplacePositionParams).toEqual([
			{
				state: 'wi',
				county: 'adams-county',
				city: 'quincy-town',
				subplace: 'township-clerk',
				positionSlug: 'treasurer-joint',
			},
		]);
		expect(cityPositionParams).toEqual([]);
	});

	test('OK joint city office maps to subplacePositionParams with county expansion', () => {
		const okMap = new Map([['ok/binger', 'ok/caddo-county']]);
		const { subplacePositionParams, cityPositionParams } = buildRaceRouteParams(
			[{ slug: 'ok/binger/city-clerk/treasurer-joint', positionLevel: 'CITY' }],
			okMap,
		);
		expect(subplacePositionParams).toEqual([
			{
				state: 'ok',
				county: 'caddo-county',
				city: 'binger',
				subplace: 'city-clerk',
				positionSlug: 'treasurer-joint',
			},
		]);
		expect(cityPositionParams).toEqual([]);
	});
});

describe('fetchStateElectionSitemapEntries', () => {
	const originalFetch = globalThis.fetch;
	const base = 'https://goodparty.org';

	type MockPlace = { slug: string; mtfcc: string; name: string };
	type MockCity = { slug: string; countyName: string; name?: string; mtfcc?: string };
	type MockRace = { slug: string; positionLevel: string };

	/**
	 * Stands in for the /v1 sweeps the state band reads, and returns the URLs it was
	 * asked for so a test can assert which queries did *not* happen. `cities`,
	 * `towns` and `countyChildren` are separate because they are separate upstream
	 * queries — serving `towns` from the G4110 sweep, or the children from the state
	 * sweep, would hide the very bugs these tests cover.
	 */
	function mockUpstream(opts: {
		places?: MockPlace[];
		cities?: MockCity[];
		towns?: MockCity[];
		races?: MockRace[];
		/** county slug → its `children`, as /v1/elections/places?slug=…&includeChildren=true returns them. */
		countyChildren?: Record<string, Array<{ slug: string; mtfcc: string }>>;
	}): string[] {
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			urls.push(String(input));
			const json = (body: unknown) =>
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});

			if (url.pathname.endsWith('/v1/elections/races')) return json(opts.races ?? []);
			// The county walk is the /v1/elections/places call keyed on one slug, not on state.
			const slug = url.searchParams.get('slug');
			if (slug) return json([{ children: opts.countyChildren?.[slug] ?? [] }]);
			// The municipal sweeps are the /v1/elections/places calls that filter on mtfcc.
			if (url.searchParams.get('mtfcc') === 'G4110') return json(opts.cities ?? []);
			if (url.searchParams.get('mtfcc') === 'G4040') return json(opts.towns ?? []);
			return json(opts.places ?? []);
		}) as typeof fetch;
		return urls;
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
	});

	// All 51 of these pages were absent from every shard while the counties,
	// cities and position pages beneath them were listed: the state is not a row
	// in `places`, so nothing else emits it.
	test('emits the state index page itself', async () => {
		mockUpstream({});

		const entries = await fetchStateElectionSitemapEntries('AL', base);

		expect(entries.map((e) => e.url)).toEqual([`${base}/elections/al`]);
	});

	// A sitemap URL that disagrees with the page's self-referencing canonical
	// (built from the lowercased path) sends conflicting signals.
	test('lowercases the state segment to match the page canonical', async () => {
		mockUpstream({});

		const entries = await fetchStateElectionSitemapEntries('dc', base);

		expect(entries[0]?.url).toBe(`${base}/elections/dc`);
	});

	// Beatrice, NE was listed twice: the city and its Census filler twin "Beatrice city",
	// which held only the airport authority board and now redirects to the city.
	test('drops a Census city twin page but keeps its position pages', async () => {
		mockUpstream({
			places: [{ slug: 'ne/gage-county', mtfcc: 'G4020', name: 'Gage County' }],
			cities: [{ slug: 'ne/beatrice', countyName: 'Gage', name: 'Beatrice', mtfcc: 'G4110' }],
			towns: [{ slug: 'ne/gage-county/beatrice-city', countyName: 'Gage', name: 'Beatrice city', mtfcc: 'G4040' }],
			races: [{ slug: 'ne/gage-county/beatrice-city/airport-district-board', positionLevel: 'LOCAL' }],
		});

		const urls = (await fetchStateElectionSitemapEntries('NE', base)).map(e => e.url);

		expect(urls).toContain(`${base}/elections/ne/gage-county/beatrice`);
		expect(urls).not.toContain(`${base}/elections/ne/gage-county/beatrice-city`);
		expect(urls).toContain(`${base}/elections/ne/gage-county/beatrice-city/position/airport-district-board`);
	});

	test('gives the state a priority at least as high as its counties and cities', async () => {
		mockUpstream({
			places: [{ slug: 'al/autauga-county', mtfcc: 'G4020', name: 'Autauga County' }],
			cities: [{ slug: 'al/prattville', countyName: 'Autauga County' }],
		});

		const entries = await fetchStateElectionSitemapEntries('AL', base);
		const byUrl = new Map(entries.map((e) => [e.url, e]));

		expect(byUrl.get(`${base}/elections/al`)?.priority).toBe(0.8);
		expect(byUrl.get(`${base}/elections/al`)?.changeFrequency).toBe('weekly');
		expect(byUrl.get(`${base}/elections/al/autauga-county`)?.priority).toBe(0.7);
		expect(byUrl.get(`${base}/elections/al/autauga-county/prattville`)?.priority).toBe(0.7);
	});

	test('lists the state once even if a place row carries the state slug', async () => {
		mockUpstream({
			places: [
				{ slug: 'al', mtfcc: 'G4020', name: 'Alabama' },
				{ slug: 'al', mtfcc: 'G5420', name: 'Alabama' },
			],
		});

		const entries = await fetchStateElectionSitemapEntries('AL', base);

		expect(entries.filter((e) => e.url === `${base}/elections/al`)).toHaveLength(1);
	});

	// Towns are TOWN_MTFCC, not CITY_MTFCC. This query used to ask for G4110 only,
	// so New England town pages were in no shard at all even though they render
	// and their own county pages link to them.
	test('lists G4040 towns, not just G4110 cities', async () => {
		mockUpstream({
			places: [{ slug: 'vt/windham-county', mtfcc: 'G4020', name: 'Windham County' }],
			towns: [{ slug: 'vt/brattleboro-town', countyName: 'Windham County' }],
		});

		const entries = await fetchStateElectionSitemapEntries('VT', base);

		expect(entries.map((e) => e.url)).toContain(
			`${base}/elections/vt/windham-county/brattleboro-town`,
		);
	});

	// The "-town" suffix is part of the slug: /elections/vt/windham-county/brattleboro
	// 404s. Deriving the segment by stripping the suffix would advertise dead URLs.
	test('keeps the -town suffix rather than stripping it', async () => {
		mockUpstream({
			places: [{ slug: 'vt/windham-county', mtfcc: 'G4020', name: 'Windham County' }],
			towns: [{ slug: 'vt/brattleboro-town', countyName: 'Windham County' }],
		});

		const entries = await fetchStateElectionSitemapEntries('VT', base);
		const urls = entries.map((e) => e.url);

		expect(urls).not.toContain(`${base}/elections/vt/windham-county/brattleboro`);
	});

	// A state whose municipal rows are all towns contributed zero municipal URLs
	// under the G4110-only query, however many towns it had.
	test('a state with no city rows at all still gets municipal entries', async () => {
		mockUpstream({
			places: [{ slug: 'vt/orange-county', mtfcc: 'G4020', name: 'Orange County' }],
			cities: [],
			towns: [
				{ slug: 'vt/randolph-town', countyName: 'Orange County' },
				{ slug: 'vt/chelsea-town', countyName: 'Orange County' },
			],
		});

		const entries = await fetchStateElectionSitemapEntries('VT', base);
		const municipal = entries.filter((e) => e.url.split('/').length === 7);

		expect(municipal.map((e) => e.url)).toEqual([
			`${base}/elections/vt/orange-county/randolph-town`,
			`${base}/elections/vt/orange-county/chelsea-town`,
		]);
	});

	test('cities and towns both land, without double-counting either', async () => {
		mockUpstream({
			places: [{ slug: 'ma/worcester-county', mtfcc: 'G4020', name: 'Worcester County' }],
			cities: [{ slug: 'ma/worcester', countyName: 'Worcester County' }],
			towns: [{ slug: 'ma/brookfield-town', countyName: 'Worcester County' }],
		});

		const entries = await fetchStateElectionSitemapEntries('MA', base);
		const urls = entries.map((e) => e.url);

		expect(urls).toContain(`${base}/elections/ma/worcester-county/worcester`);
		expect(urls).toContain(`${base}/elections/ma/worcester-county/brookfield-town`);
		expect(new Set(urls).size).toBe(urls.length);
	});

	// Maine tags some district rows as municipality-shaped; the district filter has
	// to keep applying to the town sweep, not just the city sweep.
	test('still filters school districts out of the town sweep', async () => {
		mockUpstream({
			places: [{ slug: 'me/androscoggin-county', mtfcc: 'G4020', name: 'Androscoggin County' }],
			towns: [
				{ slug: 'me/auburn-town', countyName: 'Androscoggin County' },
				{ slug: 'me/rsu-52-school-district', countyName: 'Androscoggin County' },
			],
		});

		const entries = await fetchStateElectionSitemapEntries('ME', base);
		const urls = entries.map((e) => e.url);

		expect(urls).toContain(`${base}/elections/me/androscoggin-county/auburn-town`);
		expect(urls).not.toContain(
			`${base}/elections/me/androscoggin-county/rsu-52-school-district`,
		);
	});

	// Connecticut: both state-level municipal sweeps return nothing whatever mtfcc
	// you ask for, so CT contributed zero municipal URLs even after the town sweep
	// was added. The towns are reachable from the counties, which is how the county
	// index pages link to them.
	test('falls back to walking the counties when the state sweep finds no municipality', async () => {
		mockUpstream({
			places: [{ slug: 'ct/fairfield-county', mtfcc: 'G4020', name: 'Fairfield County' }],
			cities: [],
			towns: [],
			countyChildren: {
				'ct/fairfield-county': [
					{ slug: 'ct/fairfield-county/bethel-town', mtfcc: 'G4040' },
					{ slug: 'ct/fairfield-county/greenwich-town', mtfcc: 'G4040' },
				],
			},
		});

		const entries = await fetchStateElectionSitemapEntries('CT', base);
		const urls = entries.map((e) => e.url);

		expect(urls).toContain(`${base}/elections/ct/fairfield-county/bethel-town`);
		expect(urls).toContain(`${base}/elections/ct/fairfield-county/greenwich-town`);
	});

	// The first attempt at this gated on the sweep being empty, and a preview build
	// showed CT still emitting zero municipal URLs. A row the sweep returns is still
	// dropped unless its countyName matches a county place, so "returned rows" and
	// "produced a usable municipality" are different things and the gate has to be
	// the second one.
	test('walks the counties when the sweep returns rows that map to no county', async () => {
		mockUpstream({
			places: [{ slug: 'ct/fairfield-county', mtfcc: 'G4020', name: 'Fairfield County' }],
			towns: [{ slug: 'ct/orphan-town', countyName: 'Greater Bridgeport Planning Region' }],
			countyChildren: {
				'ct/fairfield-county': [{ slug: 'ct/fairfield-county/darien-town', mtfcc: 'G4040' }],
			},
		});

		const entries = await fetchStateElectionSitemapEntries('CT', base);
		const urls = entries.map((e) => e.url);

		expect(urls).toContain(`${base}/elections/ct/fairfield-county/darien-town`);
		// The unmappable row is still dropped; it has no county to sit under.
		expect(urls.some((u) => u.includes('orphan-town'))).toBe(false);
	});

	// Connecticut's cities (`ct/hartford`) carry a planning region and are no county's
	// child, so neither the sweep nor the walk placed them: their pages and their
	// offices' pages were missing from the shard. A town that holds only its town clerk
	// folds into its city; Derby's town, which holds the city government, does not.
	test('lists Connecticut cities under their known county and folds town-clerk-only towns', async () => {
		mockUpstream({
			places: [
				{ slug: 'ct/fairfield-county', mtfcc: 'G4020', name: 'Fairfield County' },
				{ slug: 'ct/new-haven-county', mtfcc: 'G4020', name: 'New Haven County' },
			],
			cities: [
				{ slug: 'ct/bridgeport', countyName: 'Greater Bridgeport', name: 'Bridgeport', mtfcc: 'G4110' },
				{ slug: 'ct/stamford', countyName: 'Western Connecticut', name: 'Stamford', mtfcc: 'G4110' },
				{ slug: 'ct/derby', countyName: 'Naugatuck Valley', name: 'Derby', mtfcc: 'G4110' },
			],
			towns: [
				{ slug: 'ct/fairfield-county/bridgeport-town', countyName: 'Greater Bridgeport', name: 'Bridgeport Town', mtfcc: 'G4040' },
				{ slug: 'ct/new-haven-county/derby-town', countyName: 'Naugatuck Valley', name: 'Derby Town', mtfcc: 'G4040' },
			],
			countyChildren: {
				'ct/fairfield-county': [{ slug: 'ct/fairfield-county/bridgeport-town', mtfcc: 'G4040' }],
				'ct/new-haven-county': [{ slug: 'ct/new-haven-county/derby-town', mtfcc: 'G4040' }],
			},
			races: [
				{ slug: 'ct/bridgeport/city-executive-mayor', positionLevel: 'CITY' },
				{ slug: 'ct/fairfield-county/bridgeport-town/town-clerk-as-separate-from-city-clerk-ct-only', positionLevel: 'CITY' },
				{ slug: 'ct/new-haven-county/derby-town/city-executive-mayor', positionLevel: 'CITY' },
			],
		});

		const urls = (await fetchStateElectionSitemapEntries('CT', base)).map((e) => e.url);

		expect(urls).toContain(`${base}/elections/ct/fairfield-county/bridgeport`);
		expect(urls).toContain(`${base}/elections/ct/fairfield-county/stamford`);
		expect(urls).toContain(`${base}/elections/ct/new-haven-county/derby`);
		expect(urls).toContain(`${base}/elections/ct/fairfield-county/bridgeport/position/city-executive-mayor`);
		expect(urls).not.toContain(`${base}/elections/ct/fairfield-county/bridgeport-town`);
		expect(urls).toContain(`${base}/elections/ct/new-haven-county/derby-town`);
		expect(urls.filter((u) => /\/elections\/ct\/[^/]+$/.test(u) && !u.endsWith('-county'))).toHaveLength(0);
	});

	// The walk costs one request per county, so it must stay off for the 50 states
	// whose sweep works. Widening it would be ~3,255 extra calls.
	test('does not walk the counties when the sweep maps to a county', async () => {
		const urls = mockUpstream({
			places: [{ slug: 'al/autauga-county', mtfcc: 'G4020', name: 'Autauga County' }],
			cities: [{ slug: 'al/prattville', countyName: 'Autauga County' }],
			countyChildren: {
				'al/autauga-county': [{ slug: 'al/autauga-county/should-not-appear', mtfcc: 'G4110' }],
			},
		});

		const entries = await fetchStateElectionSitemapEntries('AL', base);

		expect(urls.filter((u) => u.includes('includeChildren'))).toHaveLength(0);
		expect(entries.map((e) => e.url)).not.toContain(
			`${base}/elections/al/autauga-county/should-not-appear`,
		);
	});

	// The children list carries school districts too, and the walk must not turn
	// them into municipal URLs.
	test('keeps non-municipal children out of the county walk', async () => {
		mockUpstream({
			places: [{ slug: 'ct/hartford-county', mtfcc: 'G4020', name: 'Hartford County' }],
			countyChildren: {
				'ct/hartford-county': [
					{ slug: 'ct/hartford-county/berlin-town', mtfcc: 'G4040' },
					{ slug: 'ct/hartford-county/berlin-school-district', mtfcc: 'G5420' },
				],
			},
		});

		const entries = await fetchStateElectionSitemapEntries('CT', base);
		const urls = entries.map((e) => e.url);

		expect(urls).toContain(`${base}/elections/ct/hartford-county/berlin-town`);
		expect(urls).not.toContain(`${base}/elections/ct/hartford-county/berlin-school-district`);
	});

	// Town-level *position* pages were collateral damage: buildRaceEntries skips a
	// city race it cannot map to a county, and towns had no mapping at all.
	test('town position pages resolve now that towns are in the county lookup', async () => {
		mockUpstream({
			places: [{ slug: 'vt/windham-county', mtfcc: 'G4020', name: 'Windham County' }],
			towns: [{ slug: 'vt/brattleboro-town', countyName: 'Windham County' }],
			races: [{ slug: 'vt/brattleboro-town/town-moderator', positionLevel: 'CITY' }],
		});

		const entries = await fetchStateElectionSitemapEntries('VT', base);

		expect(entries.map((e) => e.url)).toContain(
			`${base}/elections/vt/windham-county/brattleboro-town/position/town-moderator`,
		);
	});
});

/**
 * The route-params twin of the band above. These two functions read the same
 * upstream sweeps and must agree: this one feeds generateStaticParams, so if it
 * drops a tier the sitemap still advertises it and we publish URLs that were
 * never prerendered. Covered separately because nothing else fails when only one
 * of the pair regresses.
 */
describe('fetchStateElectionRouteParams', () => {
	const originalFetch = globalThis.fetch;

	type MockPlace = { slug: string; mtfcc: string; name: string };
	type MockCity = { slug: string; countyName: string };
	type MockRace = { slug: string; positionLevel: string };

	function mockUpstream(opts: {
		places?: MockPlace[];
		cities?: MockCity[];
		towns?: MockCity[];
		races?: MockRace[];
		countyChildren?: Record<string, Array<{ slug: string; mtfcc: string }>>;
	}) {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			const json = (body: unknown) =>
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});

			if (url.pathname.endsWith('/v1/elections/races')) return json(opts.races ?? []);
			const slug = url.searchParams.get('slug');
			if (slug) return json([{ children: opts.countyChildren?.[slug] ?? [] }]);
			if (url.searchParams.get('mtfcc') === 'G4110') return json(opts.cities ?? []);
			if (url.searchParams.get('mtfcc') === 'G4040') return json(opts.towns ?? []);
			return json(opts.places ?? []);
		}) as typeof fetch;
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
	});

	test('includes G4040 towns in cityParams, not just G4110 cities', async () => {
		mockUpstream({
			places: [{ slug: 'vt/windham-county', mtfcc: 'G4020', name: 'Windham County' }],
			towns: [{ slug: 'vt/brattleboro-town', countyName: 'Windham County' }],
		});

		const { cityParams } = await fetchStateElectionRouteParams('VT');

		expect(cityParams).toEqual([
			{ state: 'vt', county: 'windham-county', city: 'brattleboro-town' },
		]);
	});

	test('a state with no city rows at all still gets cityParams entries', async () => {
		mockUpstream({
			places: [{ slug: 'vt/orange-county', mtfcc: 'G4020', name: 'Orange County' }],
			cities: [],
			towns: [
				{ slug: 'vt/randolph-town', countyName: 'Orange County' },
				{ slug: 'vt/chelsea-town', countyName: 'Orange County' },
			],
		});

		const { cityParams } = await fetchStateElectionRouteParams('VT');

		expect(cityParams.map((p) => p.city)).toEqual(['randolph-town', 'chelsea-town']);
	});

	// The pairing that matters: whatever the sitemap advertises at the municipal
	// tier has to be prerenderable from these params, or we publish URLs that
	// were never built.
	test('emits the same municipal set the sitemap band advertises', async () => {
		const upstream = {
			places: [{ slug: 'nh/hillsborough-county', mtfcc: 'G4020', name: 'Hillsborough County' }],
			cities: [{ slug: 'nh/nashua', countyName: 'Hillsborough County' }],
			towns: [{ slug: 'nh/merrimack-town', countyName: 'Hillsborough County' }],
		};

		mockUpstream(upstream);
		const { cityParams } = await fetchStateElectionRouteParams('NH');

		mockUpstream(upstream);
		const entries = await fetchStateElectionSitemapEntries('NH', 'https://goodparty.org');

		const fromParams = cityParams
			.map((p) => `https://goodparty.org/elections/${p.state}/${p.county}/${p.city}`)
			.sort();
		const fromSitemap = entries
			.map((e) => e.url)
			.filter((u) => u.split('/').length === 7 && !u.includes('/position/'))
			.sort();

		expect(fromParams).toEqual(fromSitemap);
	});

	// The pair must agree on Connecticut too, or the sitemap advertises CT towns
	// that were never prerendered.
	test('walks the counties for a state whose sweep finds no municipality', async () => {
		mockUpstream({
			places: [{ slug: 'ct/fairfield-county', mtfcc: 'G4020', name: 'Fairfield County' }],
			cities: [],
			towns: [],
			countyChildren: {
				'ct/fairfield-county': [{ slug: 'ct/fairfield-county/bethel-town', mtfcc: 'G4040' }],
			},
		});

		const { cityParams } = await fetchStateElectionRouteParams('CT');

		expect(cityParams).toEqual([
			{ state: 'ct', county: 'fairfield-county', city: 'bethel-town' },
		]);
	});

	// The position tier needs its own assertion: cityParams can be correct while
	// cityPositionParams is empty, because the latter resolves the town through
	// citySlugToCountySlug inside buildRaceRouteParams. That combination prerenders
	// the town index pages and none of the office pages under them, while the
	// sitemap advertises both.
	test('a town race produces cityPositionParams, not just cityParams', async () => {
		mockUpstream({
			places: [{ slug: 'vt/windham-county', mtfcc: 'G4020', name: 'Windham County' }],
			towns: [{ slug: 'vt/brattleboro-town', countyName: 'Windham County' }],
			races: [{ slug: 'vt/brattleboro-town/town-moderator', positionLevel: 'CITY' }],
		});

		const { cityPositionParams } = await fetchStateElectionRouteParams('VT');

		expect(cityPositionParams).toEqual([
			{
				state: 'vt',
				county: 'windham-county',
				city: 'brattleboro-town',
				positionSlug: 'town-moderator',
			},
		]);
	});
});

describe('per-state race paging', () => {
	const originalFetch = globalThis.fetch;
	const originalConsoleError = console.error;
	const base = 'https://goodparty.org';

	type MockRace = { slug: string; positionLevel: string };

	const stateRaces = (count: number): MockRace[] =>
		Array.from({ length: count }, (_, i) => ({
			slug: `pa/office-${String(i).padStart(6, '0')}`,
			positionLevel: 'STATE',
		}));

	/**
	 * Serves `/v1/elections/races` the way election-api pages it: `pageSize` distinct slugs
	 * per page in slug order, an empty array past the end, and a 404 for a first
	 * page that matches nothing. `failPage` answers that page with a 500.
	 */
	function mockRaces(races: MockRace[], opts: { failPage?: number } = {}): URLSearchParams[] {
		const raceQueries: URLSearchParams[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			const json = (body: unknown, status = 200) =>
				new Response(JSON.stringify(body), {
					status,
					headers: { 'content-type': 'application/json' },
				});
			if (!url.pathname.endsWith('/v1/elections/races')) return json([]);
			raceQueries.push(url.searchParams);
			const page = Number(url.searchParams.get('page') ?? '1');
			const pageSize = Number(url.searchParams.get('pageSize') ?? '1000');
			if (page === opts.failPage) return json({ message: 'boom' }, 500);
			const slice = races.slice((page - 1) * pageSize, page * pageSize);
			if (slice.length === 0 && page === 1) return json({ message: 'No races found' }, 404);
			return json(slice);
		}) as typeof fetch;
		return raceQueries;
	}

	const positionUrls = (entries: { url: string }[]) => entries.filter((e) => e.url.includes('/position/'));

	afterEach(() => {
		globalThis.fetch = originalFetch;
		console.error = originalConsoleError;
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
		console.error = originalConsoleError;
	});

	// The bug this guards: an unpaged call stopped at election-api's silent
	// 1,000-slug default, so big states listed exactly 1,000 offices.
	test('walks every page, so a state past one page lists all its offices', async () => {
		const races = stateRaces(RACE_PAGE_SIZE * 2 + 7);
		const queries = mockRaces(races);

		const entries = await fetchStateElectionSitemapEntries('PA', base);

		expect(positionUrls(entries)).toHaveLength(races.length);
		expect(queries.map((q) => q.get('page'))).toEqual(['1', '2', '3']);
		expect(queries.every((q) => q.get('pageSize') === String(RACE_PAGE_SIZE))).toBe(true);
	});

	test('a state that fits on one page makes one call', async () => {
		const queries = mockRaces(stateRaces(1500));

		const entries = await fetchStateElectionSitemapEntries('PA', base);

		expect(positionUrls(entries)).toHaveLength(1500);
		expect(queries).toHaveLength(1);
	});

	// An exactly-full last page can only be told apart from a full middle page by
	// asking for the next one, which comes back empty rather than 404.
	test('an exactly full last page ends on the empty page after it', async () => {
		const queries = mockRaces(stateRaces(RACE_PAGE_SIZE));

		const entries = await fetchStateElectionSitemapEntries('PA', base);

		expect(positionUrls(entries)).toHaveLength(RACE_PAGE_SIZE);
		expect(queries.map((q) => q.get('page'))).toEqual(['1', '2']);
	});

	// The page size counts distinct slugs. Without positionNames projected the API
	// returns every row for the page's slugs, so a last page can hold a full
	// page of rows. The walk asks for one more page, gets nothing, and stops,
	// with every race from the first page kept.
	test('a last page with more rows than slugs ends the walk one empty page later', async () => {
		const distinct = stateRaces(RACE_PAGE_SIZE - 1);
		const rows = [...distinct, { ...distinct[0]! }];
		const queries: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			const isRaces = url.pathname.endsWith('/v1/elections/races');
			if (isRaces) queries.push(url.searchParams.get('page') ?? '');
			const body = isRaces && url.searchParams.get('page') === '1' ? rows : [];
			return new Response(JSON.stringify(body), { status: 200 });
		}) as typeof fetch;

		const entries = await fetchStateElectionSitemapEntries('PA', base);

		expect(rows).toHaveLength(RACE_PAGE_SIZE);
		expect(queries).toEqual(['1', '2']);
		expect(positionUrls(entries)).toHaveLength(RACE_PAGE_SIZE - 1);
	});

	test('a state with no races at all (a 404 on page one) is just empty', async () => {
		mockRaces([]);

		const entries = await fetchStateElectionSitemapEntries('PA', base);

		expect(positionUrls(entries)).toEqual([]);
	});

	// A partial walk looks exactly like a complete one, so the sitemap shard fails
	// instead: the crawler retries rather than reading a short list as the truth.
	test('a failed later page fails the sitemap shard rather than truncating it', async () => {
		mockRaces(stateRaces(RACE_PAGE_SIZE + 5), { failPage: 2 });

		await expect(fetchStateElectionSitemapEntries('PA', base)).rejects.toThrow('election-api 500');
	});

	// The build must not fail on an upstream blip, but it must not prerender a
	// silently short list either: it logs and prerenders none of the state's
	// position pages, which still render on demand.
	test('route params log a failed walk and prerender no positions for the state', async () => {
		mockRaces(stateRaces(RACE_PAGE_SIZE + 5), { failPage: 2 });
		const logged: unknown[][] = [];
		console.error = (...args: unknown[]) => {
			logged.push(args);
		};

		const { statePositionParams } = await fetchStateElectionRouteParams('PA');

		expect(statePositionParams).toEqual([]);
		expect(logged.some((args) => String(args[0]).includes('race walk failed for PA'))).toBe(true);
	});

	test('route params walk the same pages as the sitemap, so the two stay in step', async () => {
		const races = stateRaces(RACE_PAGE_SIZE + 3);

		mockRaces(races);
		const { statePositionParams } = await fetchStateElectionRouteParams('PA');
		mockRaces(races);
		const entries = await fetchStateElectionSitemapEntries('PA', base);

		const fromParams = statePositionParams.map((p) => `${base}/elections/${p.state}/position/${p.positionSlug}`).sort();
		expect(fromParams).toEqual(positionUrls(entries).map((e) => e.url).sort());
		expect(fromParams).toHaveLength(races.length);
	});
});

describe('honest lastmod (Illinois test, gp-seo wi-20261218-r01)', () => {
	const originalFetch = globalThis.fetch;
	const base = 'https://goodparty.org';
	const today = new Date().toISOString().slice(0, 10);

	function mockUpstream(opts: {
		places?: Array<{ slug: string; mtfcc: string; name: string; updatedAt?: string }>;
		cities?: Array<{ slug: string; countyName: string; updatedAt?: string }>;
		races?: Array<{ slug: string; positionLevel: string; updatedAt?: string }>;
	}): string[] {
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			urls.push(String(input));
			const json = (body: unknown) =>
				new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
			if (url.pathname.endsWith('/v1/elections/races')) return json(opts.races ?? []);
			if (url.searchParams.get('slug')) return json([{ children: [] }]);
			if (url.searchParams.get('mtfcc') === 'G4110') return json(opts.cities ?? []);
			if (url.searchParams.get('mtfcc') === 'G4040') return json([]);
			return json(opts.places ?? []);
		}) as typeof fetch;
		return urls;
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
	});

	test('is limited to Illinois', () => {
		expect([...HONEST_LASTMOD_STATES]).toEqual(['IL']);
	});

	test('dates Illinois pages by their data and rolls the newest date up to the hubs', async () => {
		mockUpstream({
			places: [
				{ slug: 'il/adams-county', mtfcc: 'G4020', name: 'Adams County', updatedAt: '2026-11-02T08:00:00.000Z' },
				{ slug: 'il/cook-county', mtfcc: 'G4020', name: 'Cook County', updatedAt: '2026-10-01T08:00:00.000Z' },
			],
			cities: [{ slug: 'il/clayton', countyName: 'Adams County', updatedAt: '2026-09-15T08:00:00.000Z' }],
			races: [
				{ slug: 'il/clayton/city-legislature', positionLevel: 'CITY', updatedAt: '2026-12-03T20:00:00.000Z' },
				// Two rows for one office: the newest wins.
				{ slug: 'il/adams-county/county-sheriff', positionLevel: 'COUNTY', updatedAt: '2026-08-01T00:00:00.000Z' },
				{ slug: 'il/adams-county/county-sheriff', positionLevel: 'COUNTY', updatedAt: '2026-11-20T00:00:00.000Z' },
			],
		});

		const entries = await fetchStateElectionSitemapEntries('IL', base);
		const lastmod = new Map(entries.map((e) => [e.url, e.lastModified]));

		expect(lastmod.get(`${base}/elections/il/adams-county/clayton/position/city-legislature`)).toBe('2026-12-03');
		expect(lastmod.get(`${base}/elections/il/adams-county/position/county-sheriff`)).toBe('2026-11-20');
		// The city moves when its office does.
		expect(lastmod.get(`${base}/elections/il/adams-county/clayton`)).toBe('2026-12-03');
		expect(lastmod.get(`${base}/elections/il/adams-county`)).toBe('2026-12-03');
		// A county with no newer office keeps its own date.
		expect(lastmod.get(`${base}/elections/il/cook-county`)).toBe('2026-10-01');
		expect(lastmod.get(`${base}/elections/il`)).toBe('2026-12-03');
		expect([...lastmod.values()]).not.toContain(today);
	});

	test('asks for updatedAt only for Illinois', async () => {
		const ilUrls = mockUpstream({});
		await fetchStateElectionSitemapEntries('IL', base);
		expect(ilUrls.every((u) => decodeURIComponent(u).includes('updatedAt'))).toBe(true);

		const alUrls = mockUpstream({});
		await fetchStateElectionSitemapEntries('AL', base);
		expect(alUrls.some((u) => decodeURIComponent(u).includes('updatedAt'))).toBe(false);
	});

	test('leaves every other state on the old behavior (the control)', async () => {
		mockUpstream({
			places: [{ slug: 'al/autauga-county', mtfcc: 'G4020', name: 'Autauga County', updatedAt: '2026-01-01T00:00:00Z' }],
			races: [{ slug: 'al/autauga-county/county-sheriff', positionLevel: 'COUNTY', updatedAt: '2026-01-01T00:00:00Z' }],
		});

		const entries = await fetchStateElectionSitemapEntries('AL', base);

		expect(entries.length).toBeGreaterThan(0);
		for (const e of entries) expect(e.lastModified).toBe(today);
	});

	test('omits lastmod rather than stamping today when nothing dates a page', () => {
		const out = applyHonestLastmod(
			[{ url: `${base}/elections/il/x-county`, lastModified: today, changeFrequency: 'weekly', priority: 0.7 }],
			base,
			[['/elections/il/x-county', 'not a date'], ['/elections/il/y-county', undefined]],
		);

		expect(out).toEqual([{ url: `${base}/elections/il/x-county`, changeFrequency: 'weekly', priority: 0.7 }]);
	});
});

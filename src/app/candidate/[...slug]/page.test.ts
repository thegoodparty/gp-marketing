import { afterEach, describe, expect, test } from 'bun:test';
import '~/testing/nextCacheMock';

/**
 * ENG-11803: the legacy /candidate page once published a removed person's photo
 * in its hero and its link preview. `candidateAvatarUrl` carries the rule, but its
 * own tests stay green if the route stops applying it — swapping the call back to
 * `resolveProfileImageUrl` fails nothing. This pins the metadata surface to the
 * removals feed. Only `globalThis.fetch` is stubbed, matching electionsApi.test.ts.
 */

const PID = '11111111-1111-1111-1111-111111111111';
const VENDOR = 'https://assets.civicengine.com/uploads/candidate/headshot/693945/693945.jpg';

const CANDIDATE = {
	id: 'c1',
	slug: 'jane-doe/ny-senate',
	firstName: 'Jane',
	lastName: 'Doe',
	positionName: 'State Senator',
	personId: PID,
	image: VENDOR,
	about: null,
};

const originalFetch = globalThis.fetch;

function mockFeeds(unlisted: unknown, status = 200) {
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes('/v1/public-person-profiles/unlisted')) {
			return new Response(JSON.stringify(unlisted), { status });
		}
		if (url.includes('/v1/elections/candidacies')) {
			return new Response(JSON.stringify([CANDIDATE]), { status: 200 });
		}
		if (url.includes('/v1/public-campaigns')) {
			return new Response('null', { status: 200 });
		}
		return new Response(JSON.stringify([]), { status: 200 });
	}) as unknown as typeof fetch;
}

const props = { params: Promise.resolve({ slug: ['jane-doe', 'ny-senate'] }) } as never;
const { generateMetadata } = await import('./page');

describe('/candidate link preview honours a privacy takedown', () => {
	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	test('shows the photo when nobody asked for a takedown', async () => {
		mockFeeds([]);
		const meta = await generateMetadata(props);
		expect(meta.openGraph?.images).toEqual([{ url: VENDOR }]);
	});

	test('drops the photo of a removed person', async () => {
		mockFeeds([{ personId: PID.toUpperCase() }]);
		const meta = await generateMetadata(props);
		expect(meta.openGraph?.images).toBeUndefined();
	});

	test('drops the photo when the removals feed cannot be read', async () => {
		mockFeeds([], 500);
		const meta = await generateMetadata(props);
		expect(meta.openGraph?.images).toBeUndefined();
	});
});

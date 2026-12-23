import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Drives the Demo Request block's state machine end to end against a mocked
 * `/api/demo-request`: the three steps, the two verdicts, the failure path back
 * to the contact step, and the double-submit guard. The SSR mapping test lives in
 * `~/PageSections/demoRequestBlockSection.test.tsx`; this file is the interactive
 * half, set up the same way as `claimFlow.test.tsx` (JSDOM globals, a proxied
 * `window.location` so the redirect is observable, real analytics sinks).
 */

const DOM_GLOBALS = [
	'Node',
	'NodeFilter',
	'Element',
	'HTMLElement',
	'HTMLInputElement',
	'HTMLSelectElement',
	'HTMLButtonElement',
	'HTMLFormElement',
	'HTMLIFrameElement',
	'DocumentFragment',
	'DOMParser',
	'DOMRect',
	'Event',
	'CustomEvent',
	'MouseEvent',
	'KeyboardEvent',
	'FocusEvent',
	'MutationObserver',
] as const;

let dom: JSDOM;
let root: Root;
let navigations: string[];
let trackedEvents: { name: string; props?: Record<string, unknown> }[];
let fetchCalls: { url: string; body: Record<string, unknown> }[];
let fetchResponse: () => Promise<{ ok: boolean; status: number; body: unknown }>;

beforeEach(() => {
	dom = new JSDOM('<!DOCTYPE html><html><body><div id="root"></div></body></html>', {
		url: 'http://localhost/new-demo',
		pretendToBeVisual: true,
	});
	const { window } = dom;

	globalThis.document = window.document;
	globalThis.navigator = window.navigator;
	globalThis.getComputedStyle = window.getComputedStyle.bind(window);
	for (const name of DOM_GLOBALS) {
		(globalThis as Record<string, unknown>)[name] = (window as unknown as Record<string, unknown>)[name];
	}

	navigations = [];
	trackedEvents = [];
	fetchCalls = [];
	fetchResponse = async () => ({ ok: true, status: 200, body: { outcome: 'pass', calendar_url: 'https://meetings.hubspot.com/example/demo' } });

	(window.Element.prototype as unknown as { scrollIntoView(): void }).scrollIntoView = () => {};
	const shim = window.HTMLElement.prototype as unknown as Record<string, unknown>;
	shim['attachEvent'] = () => {};
	shim['detachEvent'] = () => {};

	(window as unknown as { amplitude: unknown }).amplitude = {
		track: (name: string, props?: Record<string, unknown>) => trackedEvents.push({ name, props }),
	};
	(window as unknown as { analytics: unknown }).analytics = { track: () => {} };

	globalThis.fetch = (async (url: string, init?: { body?: string }) => {
		fetchCalls.push({ url: String(url), body: JSON.parse(init?.body ?? '{}') as Record<string, unknown> });
		const response = await fetchResponse();
		return { ok: response.ok, status: response.status, json: async () => response.body } as Response;
	}) as unknown as typeof fetch;

	const fakeLocation = { assign: (url: string) => navigations.push(url), href: window.location.href, pathname: window.location.pathname };
	globalThis.window = new Proxy(window, {
		get: (target, prop) => (prop === 'location' ? fakeLocation : Reflect.get(target, prop, target)),
	}) as unknown as Window & typeof globalThis;

	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
	if (root) {
		await act(async () => {
			root.unmount();
		});
	}
	dom.window.close();
});

async function flush(ms = 0) {
	await new Promise<void>(resolve => {
		dom.window.setTimeout(resolve, ms);
	});
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000) {
	const started = Date.now();
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error('waitUntil timed out');
		await act(async () => {
			await flush(50);
		});
	}
}

async function render(mode: 'qualify' | 'callRequest' | 'talkToExpert' = 'qualify') {
	const { DemoRequestBlock } = await import('./DemoRequestBlock');
	await act(async () => {
		root = createRoot(document.getElementById('root')!);
		root.render(React.createElement(DemoRequestBlock, { heading: 'Request a demo', body: 'Tell us about your race.', mode }));
		await flush();
	});
}

function card() {
	return document.querySelector<HTMLElement>('[data-component="DemoRequestBlock"]')!;
}

function setValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
	const proto = element instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
	element.focus();
	setter.call(element, value);
	element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
	element.dispatchEvent(new dom.window.KeyboardEvent('keyup', { bubbles: true }));
	element.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}

async function click(element: Element) {
	await act(async () => {
		element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
		await flush();
	});
}

async function submitForm() {
	await act(async () => {
		card()
			.querySelector('form')!
			.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
		await flush();
		await flush();
	});
}

async function fillRaceAndGoals() {
	await act(async () => {
		setValue(card().querySelector<HTMLInputElement>('input[name="city"]')!, 'Traverse City');
		setValue(card().querySelector<HTMLSelectElement>('select[name="state"]')!, 'MI');
		setValue(card().querySelector<HTMLSelectElement>('select[name="office"]')!, 'council');
		await flush();
	});
	await submitForm();
	expect(card().textContent).toContain('What are you hoping GoodParty.org helps with?');

	await click(card().querySelector('input[name="goals"][value="voter_data"]')!);
	await click(card().querySelector('input[name="stage"][value="ballot"]')!);
	await submitForm();
	expect(card().textContent).toContain('How do we reach you?');
}

async function fillContact() {
	await act(async () => {
		setValue(card().querySelector<HTMLInputElement>('input[name="first_name"]')!, 'Jordan');
		setValue(card().querySelector<HTMLInputElement>('input[name="last_name"]')!, 'Rivera');
		setValue(card().querySelector<HTMLInputElement>('input[name="email"]')!, 'jordan@example.com');
		setValue(card().querySelector<HTMLInputElement>('input[name="phone"]')!, '(231) 555-0142');
		await flush();
	});
}

describe('DemoRequestBlock', () => {
	test('validates each step before moving on', async () => {
		await render();

		await submitForm();
		expect(card().textContent).toContain('Please add your city, state, and office.');
		expect(card().textContent).toContain('Where are you running?');

		await fillRaceAndGoals();

		await submitForm();
		expect(card().textContent).toContain('Please add your name, a valid email, and a mobile number.');
		expect(fetchCalls).toEqual([]);
	});

	test('posts the answers to the same-origin proxy and shows the calendar on a pass', async () => {
		await render();
		dom.window.document.cookie = 'hubspotutk=0123456789abcdef0123456789abcdef';
		dom.window.document.title = 'Request a demo | GoodParty.org';
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		expect(card().textContent).toContain('Checking a few things');
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe('/api/demo-request');
		expect(fetchCalls[0]?.body).toMatchObject({
			city: 'Traverse City',
			state: 'MI',
			office: 'council',
			goals: ['voter_data'],
			stage: 'ballot',
			first_name: 'Jordan',
			email: 'jordan@example.com',
			sms_consent: false,
			hutk: '0123456789abcdef0123456789abcdef',
			page_name: 'Request a demo | GoodParty.org',
		});

		await waitUntil(() => card().textContent?.includes('Pick a time, Jordan') ?? false);

		const openLink = card().querySelector('a[target="_blank"]');
		expect(openLink).not.toBeNull();
		const openHref = openLink!.getAttribute('href')!;
		// The booking page skips its own email gate when the contact details ride along.
		expect(openHref.startsWith('https://meetings.hubspot.com/example/demo?')).toBe(true);
		expect(openHref).toContain('firstName=Jordan');
		expect(openHref).toContain('lastName=Rivera');
		expect(openHref).toContain('email=jordan%40example.com');
		expect(openHref).not.toContain('embed=true');
		await waitUntil(() => card().querySelector('iframe') !== null);
		const iframeSrc = card().querySelector('iframe')!.getAttribute('src')!;
		expect(iframeSrc).toContain('embed=true');
		expect(iframeSrc).toContain('firstName=Jordan');
		expect(trackedEvents.map(e => e.name)).toContain('Demo Request Submitted');
		expect(trackedEvents.find(e => e.name === 'Demo Request Qualified')?.props).toMatchObject({ outcome: 'pass' });
	});

	test('submits with an empty hutk when the HubSpot cookie is malformed', async () => {
		await render();
		dom.window.document.cookie = 'hubspotutk=%GG-not-decodable';
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.body).toMatchObject({ email: 'jordan@example.com', hutk: '' });
		await waitUntil(() => card().textContent?.includes('Pick a time, Jordan') ?? false);
	});

	test('shows the tour card and redirects when the verdict is tour', async () => {
		fetchResponse = async () => ({ ok: true, status: 200, body: { outcome: 'tour', redirect_url: '/product-tour', redirect_seconds: 1 } });
		await render();
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		await waitUntil(() => card().textContent?.includes('Start with the product tour') ?? false);
		expect(card().textContent).toContain('Taking you there in 1 second');
		expect(card().querySelector('a[href="/product-tour"]')).not.toBeNull();

		await waitUntil(() => navigations.includes('/product-tour'), 3000);
		expect(trackedEvents.map(e => e.name)).toContain('Demo Request Tour Redirected');
	});

	test('returns to the contact step with a generic message when the proxy fails', async () => {
		fetchResponse = async () => ({ ok: false, status: 502, body: { error: 'upstream detail that must not leak' } });
		await render();
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		await waitUntil(() => card().textContent?.includes('How do we reach you?') ?? false);
		expect(card().textContent).toContain('Something went wrong on our end.');
		expect(card().textContent).not.toContain('upstream detail');
		expect(card().querySelector<HTMLInputElement>('input[name="email"]')?.value).toBe('jordan@example.com');
	});

	test('surfaces a validation message the qualifier wrote for the candidate', async () => {
		fetchResponse = async () => ({ ok: false, status: 400, body: { error: 'Please add a mobile number.' } });
		await render();
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		await waitUntil(() => card().textContent?.includes('Please add a mobile number.') ?? false);
	});

	test('treats an unknown verdict as a failure rather than a blank card', async () => {
		fetchResponse = async () => ({ ok: true, status: 200, body: { outcome: 'pending' } });
		await render();
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();

		await waitUntil(() => card().textContent?.includes('Something went wrong on our end.') ?? false);
	});

	test('submits once even if the form is submitted twice while the request is in flight', async () => {
		let release: (() => void) | undefined;
		fetchResponse = async () =>
			new Promise(resolve => {
				release = () => resolve({ ok: true, status: 200, body: { outcome: 'pass', calendar_url: 'https://meetings.hubspot.com/example/demo' } });
			});
		await render();
		await fillRaceAndGoals();
		await fillContact();

		await submitForm();
		await act(async () => {
			card()
				.querySelector('form')
				?.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
			await flush();
		});

		expect(fetchCalls).toHaveLength(1);
		release?.();
		await waitUntil(() => card().textContent?.includes('Pick a time') ?? false);
	});
	test('escapes the calendar URL before it enters the embed markup, so a quote cannot truncate it', async () => {
		// A value with a double quote closes the data-src attribute early in the raw
		// template. DOMParser then sees a truncated URL with no ?embed=true, and the
		// rest of the string lands as junk children of the container.
		const hostile = 'https://meetings.hubspot.com/x"><img src=x>';
		fetchResponse = async () => ({ ok: true, status: 200, body: { outcome: 'pass', calendar_url: hostile } });

		await render();
		await fillRaceAndGoals();
		await fillContact();
		await submitForm();
		await waitUntil(() => card().textContent?.includes('Pick a time, Jordan') ?? false);
		await waitUntil(() => card().querySelector('iframe') !== null);

		const src = card().querySelector('iframe')!.getAttribute('src')!;
		// The attribute boundary held: the query string survived instead of being cut at the quote.
		expect(src).toContain('embed=true');
		expect(src).toContain('%22');
		expect(src).not.toContain('"');
		// Still on an allowed host, and the parsed embed came from the container we wrote, not junk.
		expect(new URL(src).hostname).toBe('meetings.hubspot.com');
		// The plain link carries the same encoded URL plus the prefill, and React escapes the attribute.
		const plain = card().querySelector('a[target="_blank"]')?.getAttribute('href') ?? '';
		expect(plain).not.toContain('"');
		expect(plain).toContain('firstName=Jordan');
		expect(new URL(plain).hostname).toBe('meetings.hubspot.com');
	});
});

describe('DemoRequestBlock in request-a-call mode', () => {
	async function fillCallForm() {
		await act(async () => {
			setValue(card().querySelector<HTMLInputElement>('input[name="first_name"]')!, 'Jordan');
			setValue(card().querySelector<HTMLInputElement>('input[name="last_name"]')!, 'Rivera');
			setValue(card().querySelector<HTMLInputElement>('input[name="email"]')!, 'jordan@example.com');
			setValue(card().querySelector<HTMLInputElement>('input[name="phone"]')!, '(231) 555-0142');
			setValue(card().querySelector<HTMLSelectElement>('select[name="office"]')!, 'mayor');
			setValue(card().querySelector<HTMLInputElement>('input[name="city"]')!, 'Traverse City');
			setValue(card().querySelector<HTMLSelectElement>('select[name="state"]')!, 'MI');
			await flush();
		});
		await click(card().querySelector('input[name="stage"][value="planning"]')!);
	}

	test('shows one form with every field and no qualifier steps', async () => {
		await render('callRequest');

		expect(card().textContent).toContain('Request a call');
		expect(card().textContent).not.toContain('Step 1 of 3');
		for (const name of ['first_name', 'last_name', 'email', 'phone', 'city']) {
			expect(card().querySelector(`input[name="${name}"]`)).not.toBeNull();
		}
		expect(card().querySelector('select[name="office"]')).not.toBeNull();
		expect(card().querySelectorAll('input[name="stage"]')).toHaveLength(4);
		expect(card().querySelector('input[name="goals"]')).toBeNull();
		expect(trackedEvents.find(e => e.name === 'Demo Request Viewed')?.props).toMatchObject({ mode: 'callRequest' });
	});

	test('requires every field before sending', async () => {
		await render('callRequest');
		await submitForm();

		expect(card().textContent).toContain('Please fill in every field');
		expect(fetchCalls).toEqual([]);
	});

	test('names the bad field when the email or phone is malformed', async () => {
		await render('callRequest');
		await fillCallForm();
		await act(async () => {
			setValue(card().querySelector<HTMLInputElement>('input[name="email"]')!, 'jordan@example');
			await flush();
		});
		await submitForm();
		expect(card().textContent).toContain('Please check your email address.');

		await act(async () => {
			setValue(card().querySelector<HTMLInputElement>('input[name="email"]')!, 'jordan@example.com');
			setValue(card().querySelector<HTMLInputElement>('input[name="phone"]')!, '555-0142');
			await flush();
		});
		await submitForm();
		expect(card().textContent).toContain('Please add your phone number with the area code.');
		expect(fetchCalls).toEqual([]);
	});

	test('posts a call request and confirms the callback number', async () => {
		fetchResponse = async () => ({ ok: true, status: 200, body: { outcome: 'call', first_name: 'Jordan' } });
		await render('callRequest');
		await fillCallForm();
		await submitForm();

		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe('/api/demo-request');
		expect(fetchCalls[0]?.body).toMatchObject({
			mode: 'call_request',
			first_name: 'Jordan',
			last_name: 'Rivera',
			email: 'jordan@example.com',
			phone: '(231) 555-0142',
			office: 'mayor',
			city: 'Traverse City',
			state: 'MI',
			stage: 'planning',
		});
		expect(fetchCalls[0]?.body).not.toHaveProperty('goals');

		await waitUntil(() => card().textContent?.includes('We will call you soon') ?? false);
		expect(card().textContent).toContain('(231) 555-0142');
		expect(card().querySelector('iframe')).toBeNull();
		expect(navigations).toEqual([]);
		expect(trackedEvents.find(e => e.name === 'Demo Request Submitted')?.props).toMatchObject({ mode: 'callRequest', stage: 'planning' });
		expect(trackedEvents.find(e => e.name === 'Demo Request Qualified')?.props).toMatchObject({ mode: 'callRequest', outcome: 'call' });
	});

	test('treats a qualifier verdict as a failure in call mode', async () => {
		fetchResponse = async () => ({
			ok: true,
			status: 200,
			body: { outcome: 'pass', calendar_url: 'https://meetings.hubspot.com/example/demo' },
		});
		await render('callRequest');
		await fillCallForm();
		await submitForm();

		await waitUntil(() => card().textContent?.includes('Something went wrong on our end.') ?? false);
		expect(card().querySelector<HTMLInputElement>('input[name="email"]')?.value).toBe('jordan@example.com');
	});
});

describe('DemoRequestBlock in talk-to-an-expert mode', () => {
	test('the qualify form sends no race question and no variant', async () => {
		await render();
		expect(card().querySelector('input[name="race_concern"]')).toBeNull();
		await fillRaceAndGoals();
		expect(card().textContent).not.toContain("What's the biggest question or concern about your race?");
		await fillContact();
		await submitForm();

		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.body).not.toHaveProperty('race_concern');
		expect(fetchCalls[0]?.body).not.toHaveProperty('variant');
	});

	test('is one short step that sends only what it asks', async () => {
		await render('talkToExpert');
		expect(card().textContent).toContain('How do we reach you?');
		expect(card().textContent).not.toContain('Step 3 of 3');
		expect(card().querySelector('select')).toBeNull();
		expect(card().querySelector('input[name="goals"]')).toBeNull();
		expect(Array.from(card().querySelectorAll('button')).map(b => b.textContent)).not.toContain('Back');
		expect(card().textContent).toContain("What's the biggest question or concern about your race?");
		expect(card().querySelectorAll('input[name="race_concern"]')).toHaveLength(6);
		expect(card().querySelector('input[name="sms_consent"]')).not.toBeNull();

		await click(card().querySelector('input[name="race_concern"][value="getting_an_ein"]')!);
		await fillContact();
		await submitForm();

		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.url).toBe('/api/demo-request');
		expect(fetchCalls[0]?.body).toMatchObject({ race_concern: 'getting_an_ein', variant: 'talkToExpert', email: 'jordan@example.com' });
		for (const key of ['city', 'state', 'office', 'office_other', 'goals', 'stage', 'mode']) {
			expect(fetchCalls[0]?.body).not.toHaveProperty(key);
		}
		expect(trackedEvents.find(e => e.name === 'Demo Request Submitted')?.props).toMatchObject({ mode: 'talkToExpert' });
		await waitUntil(() => card().textContent?.includes('Pick a time, Jordan') ?? false);
		expect(card().textContent).not.toContain('You are a fit for a live demo');
		expect(card().textContent).not.toContain('voter file');
	});

	test('the race question is optional', async () => {
		await render('talkToExpert');
		await fillContact();
		await submitForm();
		expect(fetchCalls).toHaveLength(1);
		expect(fetchCalls[0]?.body).toMatchObject({ race_concern: '', variant: 'talkToExpert' });
	});
});

import { describe, expect, mock, test } from 'bun:test';
import { renderToReadableStream } from 'react-dom/server';
import { TypographyStackSpacing } from '~/types/ui';

mock.module('next/headers', () => ({ draftMode: async () => ({ isEnabled: false }) }));

const { RichTextContentSections } = await import('./index');

/**
 * Blog articles cite statutes as numbered footnotes with a Sources list at the end of the body
 * (wi-20261221-r16), rendered on the server so crawlers read the citations.
 */

type Sections = Parameters<typeof import('./index').RichTextContentSections>[0]['contentSections'];

const citation = (text: string, href?: string) => [
	{
		_type: 'block',
		_key: `c-${text}`,
		style: 'normal',
		markDefs: href ? [{ _type: 'inlineExternalLink', _key: 'cl', field_externalLink: href }] : [],
		children: [{ _type: 'span', _key: 'cs', text, marks: href ? ['cl'] : [] }],
	},
];

const paragraph = (key: string, spans: { text: string; marks?: string[] }[], markDefs: unknown[] = []) => ({
	_type: 'block',
	_key: key,
	style: 'normal',
	markDefs,
	children: spans.map((span, i) => ({ _type: 'span', _key: `${key}-s${i}`, text: span.text, marks: span.marks ?? [] })),
});

const photoCredit = paragraph('credit', [{ text: 'Photo by ', marks: ['em'] }, { text: 'Someone on Unsplash', marks: ['em'] }]);

const faqs = {
	_type: 'faqs',
	_key: 'faq',
	list_faQs: [{ _id: 'faq1', faqOverview: { field_question: 'Who leads the commissioners court?', block_answer: citation('The county judge.') } }],
};

const article = [
	paragraph(
		'p1',
		[{ text: 'The county judge leads the commissioners court' }, { text: '.', marks: ['fn2'] }, { text: ' More text' }, { text: '.', marks: ['fn1'] }],
		[
			{ _type: 'footnote', _key: 'fn2', number: 2, citation: citation('Tex. Gov. Code § 81.001') },
			{ _type: 'footnote', _key: 'fn1', number: 1, citation: citation('Tex. Const. art. V, §§ 15, 18(b)', 'https://statutes.capitol.texas.gov/') },
		],
	),
	paragraph('p2', [{ text: 'Same source again' }, { text: '.', marks: ['fn1b'] }], [
		{ _type: 'footnote', _key: 'fn1b', number: 1, citation: citation('Tex. Const. art. V, §§ 15, 18(b)') },
	]),
	faqs,
	photoCredit,
] as unknown as Sections;

const render = async (sections: Sections) => {
	const stream = await renderToReadableStream(
		<RichTextContentSections stackSpacing={TypographyStackSpacing.EDITORIAL} contentSections={sections} />,
	);
	await stream.allReady;
	return new Response(stream).text();
};

describe('blog footnotes', () => {
	test('each footnoted span is followed by a superscript link to its note', async () => {
		const html = await render(article);
		expect(html).toMatch(/<sup><a href="#fn-2" id="fnref-2"[^>]*>2<\/a><\/sup>/);
		expect(html).toMatch(/<sup><a href="#fn-1" id="fnref-1"[^>]*>1<\/a><\/sup>/);
	});

	test('the Sources list is in number order, one entry per number, with back links', async () => {
		const html = await render(article);
		expect(html).toContain('<h2 id="sources">Sources</h2>');
		const items = [...html.matchAll(/<li[^>]*id="(fn-\d+)"/g)].map(match => match[1]);
		expect(items).toEqual(['fn-1', 'fn-2']);
		expect(html).toContain('href="https://statutes.capitol.texas.gov/"');
		expect(html).toContain('href="#fnref-2"');
	});

	test('a number used twice renders two markers that share one list entry', async () => {
		const html = await render(article);
		const markersToOne = html.match(/<sup><a href="#fn-1"/g) ?? [];
		expect(markersToOne.length).toBe(2);
		expect(html).toContain('id="fnref-1-2"');
		expect(html.match(/id="fn-1"/g)?.length).toBe(1);
		expect(html).toContain('href="#fnref-1"');
		expect(html).toContain('href="#fnref-1-2"');
	});

	test('the same mark key reused across paragraphs still gives every marker its own id', async () => {
		const reused = [1, 2].map(i =>
			paragraph(`p${i}`, [{ text: `Paragraph ${i}` }, { text: '.', marks: ['fn1'] }], [
				{ _type: 'footnote', _key: 'fn1', number: i, citation: citation(`Source ${i}`) },
			]),
		) as unknown as Sections;
		const html = await render(reused);
		expect(html).toMatch(/<sup><a href="#fn-1" id="fnref-1"/);
		expect(html).toMatch(/<sup><a href="#fn-2" id="fnref-2"/);
		expect(html).toContain('href="#fnref-2"');
	});

	test('Sources comes after the FAQ section and before the photo credit', async () => {
		const html = await render(article);
		const faq = html.indexOf('Who leads the commissioners court?');
		const sources = html.indexOf('id="sources"');
		const credit = html.indexOf('Photo by');
		expect(faq).toBeGreaterThan(-1);
		expect(sources).toBeGreaterThan(faq);
		expect(credit).toBeGreaterThan(sources);
	});

	test('a newsletter appended after the photo credit does not push Sources below the credit', async () => {
		const withNewsletter = [...(article as unknown[]), { _type: 'newsletterSection', _key: 'newsletter-end', block: {} }] as unknown as Sections;
		const html = await render(withNewsletter);
		expect(html.indexOf('id="sources"')).toBeGreaterThan(-1);
		expect(html.indexOf('id="sources"')).toBeLessThan(html.indexOf('Photo by'));
	});

	test('a closing paragraph that merely starts with "Photo" is not treated as a credit', async () => {
		const closing = paragraph('closing', [{ text: 'Photo opportunities abound for volunteers, so stop by and get involved.' }]);
		const html = await render([...(article as unknown[]).slice(0, 3), closing] as unknown as Sections);
		expect(html.indexOf('id="sources"')).toBeGreaterThan(html.indexOf('Photo opportunities abound'));
	});

	test.each(['Photo by Jane on Unsplash', 'Photo by: Jane on Unsplash', 'Photo: Jane', 'Photo credit: Jane', 'Image via Unsplash', 'Photo courtesy of the city'])(
		'"%s" counts as the photo credit',
		async credit => {
			const html = await render([...(article as unknown[]).slice(0, 3), paragraph('credit', [{ text: credit }])] as unknown as Sections);
			expect(html.indexOf('id="sources"')).toBeGreaterThan(-1);
			expect(html.indexOf(credit)).toBeGreaterThan(html.indexOf('id="sources"'));
		},
	);

	test('without a photo credit, Sources still comes before an appended newsletter', async () => {
		const sections = [...(article as unknown[]).slice(0, 3), { _type: 'newsletterSection', _key: 'newsletter-end', block: {} }] as unknown as Sections;
		const { withFootnoteSources, collectFootnotes } = await import('./footnotes');
		const keyed = sections as unknown as { _type: string; _key: string }[];
		const order = withFootnoteSources(keyed, collectFootnotes(keyed).entries).map(section => section._type);
		expect(order.slice(-2)).toEqual(['footnoteSources', 'newsletterSection']);
	});

	test('without a photo credit, Sources is the last thing in the body', async () => {
		const html = await render((article as unknown[]).slice(0, 3) as unknown as Sections);
		expect(html.trim().endsWith('</ol></article>')).toBe(true);
	});

	test('an article with no footnotes renders no markers and no Sources heading', async () => {
		const html = await render([paragraph('p', [{ text: 'Plain text.' }]), photoCredit] as unknown as Sections);
		expect(html).not.toContain('<sup');
		expect(html).not.toContain('Sources');
		expect(html).not.toContain('fn-');
	});
});

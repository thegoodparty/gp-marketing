import { PortableText, type PortableTextMarkComponentProps } from '@portabletext/react';
import { block, marks } from '~/ui/RichData';

type CitationBlocks = Parameters<typeof PortableText>[0]['value'];

type FootnoteMarkDef = { _type: 'footnote'; _key: string; number?: number; citation?: CitationBlocks };

export type FootnoteEntry = { number: number; citation: CitationBlocks; refIds: string[] };

export type FootnoteSourcesSection = { _type: 'footnoteSources'; _key: string; entries: FootnoteEntry[] };

type SectionLike = { _type?: string; _key?: string; markDefs?: unknown; children?: unknown };

const isValidNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1;

const footnoteDefs = (section: SectionLike) =>
	section._type === 'block' && Array.isArray(section.markDefs)
		? (section.markDefs as FootnoteMarkDef[]).filter(def => def?._type === 'footnote' && isValidNumber(def.number))
		: [];

// Mark keys are only unique within one block, and API writes can reuse `fn1` in every paragraph,
// so footnote keys are prefixed with their block's key before ids are assigned.
export const withUniqueFootnoteKeys = <T extends SectionLike>(sections: T[]): T[] =>
	sections.map((section, index) => {
		const defs = footnoteDefs(section);
		if (defs.length === 0) return section;
		const prefix = `${section._key ?? index}:`;
		const footnoteKeys = new Set(defs.map(def => def._key));
		const rename = (key: string) => (footnoteKeys.has(key) ? prefix + key : key);
		return {
			...section,
			markDefs: (section.markDefs as { _key: string }[]).map(def => ({ ...def, _key: rename(def._key) })),
			children: Array.isArray(section.children)
				? (section.children as { marks?: string[] }[]).map(child => (child?.marks ? { ...child, marks: child.marks.map(rename) } : child))
				: section.children,
		};
	});

export const collectFootnotes = (sections: ReadonlyArray<SectionLike>) => {
	const byNumber = new Map<number, FootnoteEntry>();
	const refIdByMarkKey = new Map<string, string>();

	for (const section of sections) {
		const defs = footnoteDefs(section);
		if (defs.length === 0) continue;
		const children = Array.isArray(section.children) ? (section.children as { marks?: string[] }[]) : [];
		const usedKeys = children.flatMap(child => child?.marks ?? []);
		const usedDefs = defs
			.filter(def => usedKeys.includes(def._key))
			.sort((a, b) => usedKeys.indexOf(a._key) - usedKeys.indexOf(b._key));

		for (const def of usedDefs) {
			const n = Number(def.number);
			const key = def._key;
			const entry = byNumber.get(n) ?? { number: n, citation: def.citation ?? [], refIds: [] };
			const refId = entry.refIds.length === 0 ? `fnref-${n}` : `fnref-${n}-${entry.refIds.length + 1}`;
			entry.refIds.push(refId);
			if ((!entry.citation || (Array.isArray(entry.citation) && entry.citation.length === 0)) && def.citation) {
				entry.citation = def.citation;
			}
			byNumber.set(n, entry);
			refIdByMarkKey.set(key, refId);
		}
	}

	const entries = [...byNumber.values()].sort((a, b) => a.number - b.number);
	return { entries, refIdByMarkKey };
};

// Articles end with an italic "Photo by X on Unsplash" line, which stays the last thing in the body.
const PHOTO_CREDIT = /^(cover |header |featured )?(photo|image)s?(\s+credits?\s*:?|\s+(by|courtesy of|courtesy|via)\s*:?|\s*:)\s/i;

const isPhotoCredit = (section: SectionLike | undefined) => {
	if (!section || section._type !== 'block' || !Array.isArray(section.children)) return false;
	const text = (section.children as { text?: string }[])
		.map(child => child?.text ?? '')
		.join('')
		.trim();
	return text.length <= 200 && PHOTO_CREDIT.test(`${text} `);
};

export const withFootnoteSources = <T extends SectionLike>(sections: T[], entries: FootnoteEntry[]): (T | FootnoteSourcesSection)[] => {
	if (entries.length === 0) return sections;
	const sourcesSection: FootnoteSourcesSection = { _type: 'footnoteSources', _key: 'footnote-sources', entries };
	// Voter-facing articles with no inline CTA get the newsletter block appended after the body,
	// so Sources goes before it, and before the photo credit when there is one.
	let last = sections.length - 1;
	while (last >= 0 && sections[last]?._type === 'newsletterSection') last -= 1;
	const insertAt = isPhotoCredit(sections[last]) ? last : last + 1;
	return [...sections.slice(0, insertAt), sourcesSection, ...sections.slice(insertAt)];
};

export const footnoteMark = (refIdByMarkKey: Map<string, string>) =>
	function Footnote(mark: PortableTextMarkComponentProps<FootnoteMarkDef>) {
		const n = mark.value?.number;
		if (!isValidNumber(n)) return <>{mark.children}</>;
		return (
			<>
				{mark.children}
				<sup>
					<a
						href={`#fn-${n}`}
						id={refIdByMarkKey.get(mark.markKey ?? '') ?? `fnref-${n}`}
						className='scroll-mt-32 px-0.5 font-medium text-blue-600 no-underline hover:underline'
						aria-label={`Source ${n}`}
					>
						{n}
					</a>
				</sup>
			</>
		);
	};

export function FootnoteSources({ entries }: { entries: FootnoteEntry[] }) {
	return (
		<>
			<h2 id='sources'>Sources</h2>
			<ol className='list-decimal pl-6 font-secondary'>
				{entries.map(entry => (
					<li key={entry.number} id={`fn-${entry.number}`} value={entry.number} className='mb-2 scroll-mt-32'>
						<PortableText value={entry.citation} components={{ marks: marks(), block: block({ isInline: true }) }} />{' '}
						{entry.refIds.map((refId, index) => (
							<a
								key={refId}
								href={`#${refId}`}
								className='ml-1 no-underline hover:underline'
								aria-label={entry.refIds.length > 1 ? `Back to reference ${entry.number}, use ${index + 1}` : `Back to reference ${entry.number}`}
							>
								{'\u21a9\ufe0e'}
							</a>
						))}
					</li>
				))}
			</ol>
		</>
	);
}

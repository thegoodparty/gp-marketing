import * as React from 'react';

import { getIcon } from '../../../sanity/utils/getIcon';

export const block_editorialContentSections = {
	name: 'block_editorialContentSections',
	title: 'Editorial Content Sections',
	description: 'Sections of content for editorial purposes.',
	options: {
		collapsible: false,
	},
	type: 'array',
	of: [
		{
			type: 'block',
			styles: [
				{ title: 'Normal', value: 'normal' },
				{ title: 'H1', value: 'h1' },
				{ title: 'H2', value: 'h2' },
				{ title: 'H3', value: 'h3' },
				{ title: 'H4', value: 'h4' },
				{ title: 'H5', value: 'h5' },
				{ title: 'H6', value: 'h6' },
				{ title: 'Quote', value: 'blockquote' },
			],
			lists: [
				{ title: 'Bullet', value: 'bullet' },
				{ title: 'Numbered', value: 'number' },
				{
					title: 'Checked',
					value: 'checked',
					icon: getIcon('ListChecked'),
					component: function CheckedDecorator(props) {
						return React.createElement(
							'span',
							{
								className: 'custom-list-checked',
							},
							props.children,
						);
					},
				},
			],
			of: [],
			marks: {
				decorators: [
					{ title: 'Strong', value: 'strong' },
					{ title: 'Emphasis', value: 'em' },
					{ title: 'Underline', value: 'underline' },
					{ title: 'Strike', value: 'strike-through' },
					{
						title: 'Highlight',
						value: 'highlight',
						icon: getIcon('PaintBrushAlt'),
						component: function HighlightDecorator(props) {
							return React.createElement(
								'span',
								{
									style: {
										backgroundColor: '#fff3a0',
									},
								},
								props.children,
							);
						},
					},
				],
				annotations: [
					{
						type: 'inlineInternalLink',
						name: 'inlineInternalLink',
					},
					{
						type: 'inlineExternalLink',
						name: 'inlineExternalLink',
					},
					{
						type: 'inlineEmailLink',
						name: 'inlineEmailLink',
					},
					{
						name: 'footnote',
						title: 'Footnote',
						type: 'object',
						icon: getIcon('Asterisk'),
						description:
							'Select the word or sentence end the note belongs to. The number shows after it and the citation goes in the Sources list at the bottom of the article. Reuse a number to point at the same source again.',
						fields: [
							{
								name: 'number',
								title: 'Number',
								type: 'number',
								validation: Rule => Rule.required().integer().min(1),
							},
							{
								name: 'citation',
								title: 'Citation',
								type: 'array',
								of: [
									{
										type: 'block',
										styles: [{ title: 'Normal', value: 'normal' }],
										lists: [],
										marks: {
											decorators: [{ title: 'Emphasis', value: 'em' }],
											annotations: [
												{
													type: 'inlineExternalLink',
													name: 'inlineExternalLink',
												},
											],
										},
									},
								],
								validation: Rule => Rule.required().min(1),
							},
						],
					},
				],
			},
		},
		{
			type: 'articleSummary',
			title: 'Article Summary',
		},
		{
			type: 'button',
			title: 'Button',
		},
		{
			type: 'imageContentSection',
			title: 'Image',
		},
		{
			type: 'videoSection',
			title: 'Video',
		},
		{
			type: 'inlineQuoteSection',
			title: 'Quote',
		},
		{
			type: 'callout',
			title: 'Callout',
		},
		{
			type: 'tableGroup',
			title: 'Table',
		},
		{
			type: 'ctaSection',
			title: 'CTA',
		},
		{
			type: 'faqs',
			title: 'FAQs',
		},
		{
			type: 'imageCta',
			title: 'Image CTA',
		},
	],
};

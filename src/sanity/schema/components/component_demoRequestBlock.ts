import { resolveValue } from '../../utils/resolveValue.ts';
import { handleReplacements } from '../../utils/handleReplacements.ts';
import { getIcon } from '../../utils/getIcon.tsx';

export const component_demoRequestBlock = {
	title: 'Demo Request Block',
	name: 'component_demoRequestBlock',
	description:
		'Demo request form. Qualify mode: three steps checked by the demo qualifier service (via /api/demo-request); candidates who pass see the sales calendar, everyone else is sent to the product tour. Request a call mode: one step, no gate; the request is logged in HubSpot and sales calls the candidate back. Talk to an expert mode: one short step sent to the talk-to-an-expert service; everyone sees the calendar.',
	type: 'object',
	icon: getIcon('Development'),
	fields: [
		{
			title: 'Mode',
			name: 'field_mode',
			description:
				'Qualify: three-step form, then the calendar or the product tour. Request a call: one-step form (name, email, phone, office, city, state, campaign stage); everyone gets a "we will call you" confirmation. Talk to an expert: one short step (name, email, mobile, an optional question about the race), then the calendar. The service each mode submits to is fixed in code, not in content.',
			type: 'string',
			options: {
				list: [
					{ title: 'Qualify (calendar or product tour)', value: 'qualify' },
					{ title: 'Request a call', value: 'callRequest' },
					{ title: 'Talk to an expert', value: 'talkToExpert' },
				],
				layout: 'radio',
			},
			initialValue: 'qualify',
		},
		{
			title: 'Heading',
			name: 'field_heading',
			type: 'string',
			initialValue: 'Running for local office? Request a demo of GoodParty.org',
		},
		{
			title: 'Body',
			name: 'field_body',
			type: 'text',
			rows: 4,
			initialValue:
				'Tell us a little about your race. If a live walkthrough is the right fit, you will pick a time on the next screen. If not, we will point you to the fastest way to see the product.',
		},
		{
			title: 'Talking Points',
			name: 'field_talkingPoints',
			description: 'Short list of what the demo covers, shown under the body copy.',
			type: 'array',
			of: [
				{
					type: 'object',
					name: 'talkingPoint',
					fields: [
						{ title: 'Title', name: 'field_title', type: 'string' },
						{ title: 'Copy', name: 'field_copy', type: 'text', rows: 2 },
					],
					preview: { select: { title: 'field_title', subtitle: 'field_copy' } },
				},
			],
		},
		{
			title: 'Background Variant',
			name: 'field_backgroundVariant',
			type: 'string',
			options: {
				list: [
					{ title: 'Cream', value: 'cream' },
					{ title: 'Midnight', value: 'midnight' },
				],
			},
			initialValue: 'cream',
		},
		{
			title: 'Settings',
			name: 'componentSettings',
			type: 'componentSettings',
			group: 'componentSettings',
		},
	],
	preview: {
		select: {
			title: 'field_heading',
		},
		prepare: (x: any) => {
			const infer = {
				singletonTitle: null,
				icon: getIcon('Development'),
				fallback: {
					title: 'Demo Request Block',
				},
			};
			const title = resolveValue('title', component_demoRequestBlock.preview.select, x);
			const subtitle = resolveValue('subtitle', component_demoRequestBlock.preview.select, x);
			const media = resolveValue('media', component_demoRequestBlock.preview.select, x);
			return handleReplacements(
				{
					title: infer.singletonTitle || title || undefined,
					subtitle: subtitle ? subtitle : infer.fallback['title'],
					media: media || infer.icon,
				},
				x,
				infer.fallback,
			);
		},
	},
	groups: [
		{
			title: 'Settings',
			name: 'componentSettings',
			icon: getIcon('Settings'),
		},
	],
};

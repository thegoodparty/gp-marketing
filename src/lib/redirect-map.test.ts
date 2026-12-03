import { describe, expect, it } from 'bun:test';
import { entriesToRedirectMap, findRedirectRule } from './redirect-map';

describe('entriesToRedirectMap', () => {
	it('keeps redirects and reads a missing permanent flag as temporary', () => {
		expect(
			entriesToRedirectMap([
				{ field_fromUrl: '/old/', field_toUrl: '/new', field_permanentRedirect: true },
				{ field_fromUrl: '/temp', field_toUrl: '/elsewhere' },
			]),
		).toEqual({
			'/old': { to: '/new', permanent: true },
			'/temp': { to: '/elsewhere', permanent: false },
		});
	});

	it('marks a gone entry as gone even when a To URL is still filled in', () => {
		expect(
			entriesToRedirectMap([
				{ field_fromUrl: '/people/jane-doe-1a2b3c4d', field_toUrl: '/elections', field_permanentRedirect: true, field_redirectGone: true },
				{ field_fromUrl: '/retired-page', field_redirectGone: true },
			]),
		).toEqual({
			'/people/jane-doe-1a2b3c4d': { gone: true },
			'/retired-page': { gone: true },
		});
	});

	it('drops entries with no From URL, and redirects with no To URL', () => {
		expect(
			entriesToRedirectMap([{ field_toUrl: '/x' }, { field_fromUrl: '/no-destination' }, { field_redirectGone: true }]),
		).toEqual({});
	});
});

describe('findRedirectRule', () => {
	const map = entriesToRedirectMap([
		{ field_fromUrl: '/people/jane-doe-1a2b3c4d', field_redirectGone: true },
		{ field_fromUrl: '/people/john-roe-99999999', field_toUrl: '/elections', field_permanentRedirect: true },
		{ field_fromUrl: '/old-page', field_redirectGone: true },
	]);

	it('answers an exact path', () => {
		expect(findRedirectRule(map, '/old-page')).toEqual({ gone: true });
		expect(findRedirectRule(map, '/people/john-roe-99999999')).toEqual({ to: '/elections', permanent: true });
	});

	it('covers every name spelling of a removed profile, since the route resolves on the id alone', () => {
		expect(findRedirectRule(map, '/people/jane-q-doe-1a2b3c4d')).toEqual({ gone: true });
		expect(findRedirectRule(map, '/people/x-1A2B3C4D')).toEqual({ gone: true });
	});

	it('does not stretch an ordinary redirect to other spellings', () => {
		expect(findRedirectRule(map, '/people/johnny-roe-99999999')).toBeUndefined();
	});

	it('leaves other profiles and paths alone', () => {
		expect(findRedirectRule(map, '/people/jane-doe-1a2b3c4e')).toBeUndefined();
		expect(findRedirectRule(map, '/people/jane-doe-1a2b3c4d/extra')).toBeUndefined();
		expect(findRedirectRule(map, '/jane-doe-1a2b3c4d')).toBeUndefined();
		expect(findRedirectRule(map, '/old-page-2')).toBeUndefined();
	});
});

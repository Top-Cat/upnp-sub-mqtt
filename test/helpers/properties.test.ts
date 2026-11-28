import { describe, expect, it } from 'vitest';
import { extractProperties } from '../../src/helpers/properties';

describe('extractProperties', () => {
    it('extracts an array of UPnP properties', () => {
        const message = {
            sid: 'uuid:test',
            body: {
                'e:propertyset': {
                    'e:property': [
                        { Volume: '25' },
                        { Mute: '0' }
                    ]
                }
            }
        };

        expect(extractProperties(message)).toEqual({
            Volume: '25',
            Mute: '0'
        });
    });

    it('extracts a single UPnP property', () => {
        const message = {
            sid: 'uuid:test',
            body: {
                'e:propertyset': {
                    'e:property': { Volume: '50' }
                }
            }
        };

        expect(extractProperties(message)).toEqual({ Volume: '50' });
    });

    it('returns the original body when it is not a property set', () => {
        const body = { status: 'ok' };

        expect(extractProperties({ sid: 'uuid:test', body })).toBe(body);
    });

    it('returns the body when the property set has no properties', () => {
        const body = { 'e:propertyset': {} };

        expect(extractProperties({ sid: 'uuid:test', body })).toBe(body);
    });
});

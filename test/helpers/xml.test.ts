import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import parseXmlResponse from '../../src/helpers/xml';

describe('parseXmlResponse', () => {
    it('parses an XML response body', async () => {
        const request = new EventEmitter() as EventEmitter & {
            setEncoding: (encoding: string) => void;
        };
        request.setEncoding = vi.fn();
        const response = { end: vi.fn() };
        const callback = vi.fn();

        const handler = parseXmlResponse<{ root: { value: string } }>(callback);
        handler(
            request as Parameters<typeof handler>[0],
            response as unknown as Parameters<typeof handler>[1]
        );
        request.emit('data', '<root><value>ok</value></root>');
        request.emit('end');

        await vi.waitFor(() => {
            expect(callback).toHaveBeenCalledWith(null, { root: { value: 'ok' } });
        });
        expect(response.end).toHaveBeenCalledOnce();
    });

    it('reports XML parse errors', async () => {
        const request = new EventEmitter() as EventEmitter & {
            setEncoding: (encoding: string) => void;
        };
        request.setEncoding = vi.fn();
        const callback = vi.fn();
        const handler = parseXmlResponse<unknown>(callback);

        handler(request as Parameters<typeof handler>[0]);
        request.emit('data', '<root>');
        request.emit('end');

        await vi.waitFor(() => expect(callback).toHaveBeenCalledOnce());
        expect(callback.mock.calls[0][0]).toBeInstanceOf(Error);
    });
});

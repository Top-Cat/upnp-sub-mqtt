import { networkInterfaces } from 'os';

export function localIps(): [string, string][] {
    const nets = networkInterfaces();
    const results: [string, string][] = [];

    for (const name of Object.keys(nets)) {
        for (const net of nets[name] ?? []) {
            const familyV4Value = typeof net.family === 'string' ? 'IPv4' : 4;
            if (net.family === familyV4Value && !net.internal) {
                results.push([name, net.address]);
            }
        }
    }

    return results;
}

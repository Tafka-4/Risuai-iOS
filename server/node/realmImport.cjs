const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Unzip, UnzipInflate } = require('fflate');

const maxEntry = 50 * 1024 ** 2; // Same per-entry limit as CharXImporter.
const maxArchive = 2 * 1024 ** 3;
const maxEntries = 10000;

// Only content hashes become storage paths. ZIP names are local card references.
async function unpack(body, directory, staged) {
    const assets = Object.create(null);
    let cardData, moduleData;
    let received = 0, expanded = 0, entries = 0, open = 0;
    const pending = [];
    const zip = new Unzip(file => {
        if (++entries > maxEntries || file.originalSize > maxEntry || file.name.length > 1024) {
            throw new RangeError('CharX entry limit');
        }
        open++;
        const parts = [];
        let length = 0;
        file.ondata = (error, bytes, final) => {
            if (error) throw error;
            length += bytes.length;
            expanded += bytes.length;
            if (length > maxEntry || expanded > maxArchive) throw new RangeError('CharX size limit');
            if (bytes.length) parts.push(bytes);
            if (!final) return;
            open--;
            if (file.originalSize != null && file.originalSize !== length) throw new Error('Incomplete entry');
            if (file.name.endsWith('/') || (file.name.endsWith('.json') && file.name !== 'card.json')) return;
            const data = parts.length === 1 ? Buffer.from(parts[0].buffer, parts[0].byteOffset, length) : Buffer.concat(parts, length);
            if (file.name === 'card.json') cardData = data.toString('utf8');
            else if (file.name === 'module.risum') moduleData = data.toString('base64');
            else {
                const key = `assets/${createHash('sha256').update(data).digest('hex')}.png`;
                assets[file.name] = key;
                if (!staged.has(key)) {
                    const temp = path.join(directory, '.upload-' + randomUUID());
                    staged.set(key, temp);
                    pending.push({ temp, data });
                }
            }
        };
        file.start();
    });
    zip.register(UnzipInflate);
    const flush = async () => {
        // Wait for all writers even on error, before cleaning up the temporary files.
        const writes = await Promise.allSettled(pending.map(({ temp, data }) =>
            fs.writeFile(temp, data, { flag: 'wx', mode: 0o600 })));
        pending.length = 0;
        for (const result of writes) if (result.status === 'rejected') throw result.reason;
    };
    for await (const chunk of body) {
        received += chunk.length;
        if (received > maxArchive) throw new RangeError('CharX download limit');
        // Bound the amount of compressed input processed before checking output sizes.
        for (let offset = 0; offset < chunk.length; offset += 16384) {
            zip.push(chunk.subarray(offset, offset + 16384));
            if (pending.length) await flush();
        }
    }
    zip.push(new Uint8Array(), true);
    if (pending.length) await flush();
    if (open || !cardData || JSON.parse(cardData)?.spec !== 'chara_card_v3') throw new Error('Invalid CharX');
    return { cardData, moduleData, assets };
}

module.exports = function realmImport(directory, shared) {
    let active = 0;
    return async (req, res) => {
        const id = req.body?.id;
        if (typeof id !== 'string' || !id || id.length > 256 || id === '.' || id === '..') return res.sendStatus(400);
        if (active >= 2) return res.set('Retry-After', '2').sendStatus(429);
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]);
        const cancel = () => controller.abort();
        res.once('close', cancel);
        const staged = new Map();
        active++;
        try {
            // No browser credentials, arbitrary target URLs or cross-origin redirects.
            const url = `https://realm.risuai.net/api/v1/download/dynamic/${encodeURIComponent(id)}?cors=true`;
            const response = await fetch(url, { headers: { 'x-risu-api-version': '4' }, redirect: 'manual', signal })
                .catch(error => {
                    if (error instanceof TypeError && !signal.aborted) return null;
                    throw error;
                });
            if (!response) return res.status(204).end();
            const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
            if (response.status === 429) {
                await response.body?.cancel();
                return res.set('Retry-After', response.headers.get('retry-after') || '5').sendStatus(429);
            }
            if (response.status !== 200 || !['application/charx', 'application/zip'].includes(type)) {
                // Legacy PNG/JSON cards and origin-specific downloads use the browser importer.
                await response.body?.cancel();
                return res.status(204).end();
            }
            const result = await unpack(response.body, directory, staged);
            signal.throwIfAborted();
            if (!await shared.publishAssets(req, staged)) return res.status(412).end();
            res.json(result);
        } catch (error) {
            if (res.destroyed) return;
            if (error.code === 'ENOSPC' || error.code === 'EDQUOT') return res.sendStatus(507);
            if (error instanceof RangeError) return res.status(413).send('CharX exceeds import limits');
            if (error.syscall) return res.status(500).send('Failed to save Realm assets');
            res.status(502).send('Incomplete or invalid Realm archive');
        } finally {
            active--;
            res.off('close', cancel);
            controller.abort();
            for (const temp of staged.values()) await fs.rm(temp, { force: true });
        }
    };
};

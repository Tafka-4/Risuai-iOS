const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const maxBytes = 8 * 1024 ** 2;
const maxFiles = 48;

// Manifest entries are [content-addressed key, decoded length], in body order.
function validManifest(entries) {
    if (!Array.isArray(entries) || !entries.length || entries.length > maxFiles) return false;
    let total = 0;
    const seen = new Set();
    for (const entry of entries) {
        if (!Array.isArray(entry) || entry.length !== 2) return false;
        const [key, size] = entry;
        if (typeof key !== 'string' || !/^assets\/[0-9a-f]{64}\.[a-z0-9A-Z]{1,55}$/.test(key) || seen.has(key)) return false;
        if (!Number.isSafeInteger(size) || size < 1) return false;
        seen.add(key);
        total += size;
    }
    return total <= maxBytes;
}

module.exports = function assetBatch(directory, shared) {
    return {
        async missing(req, res) {
            const entries = req.body;
            if (!validManifest(entries)) return res.sendStatus(400);
            if (!await shared.matches(req)) return res.status(412).end();
            const needed = await Promise.all(entries.map(async ([key, size]) => {
                const file = path.join(directory, Buffer.from(key).toString('hex'));
                const stat = await fs.stat(file).catch(error => {
                    if (error.code !== 'ENOENT') throw error;
                });
                return stat?.size !== size;
            }));
            res.json(needed);
        },
        async write(req, res) {
            let entries;
            try {
                entries = JSON.parse(req.headers['x-risu-assets']);
            } catch {
                return res.sendStatus(400);
            }
            if (!validManifest(entries) || !Buffer.isBuffer(req.body)) return res.sendStatus(400);
            // Validate the whole batch before creating any temporary files.
            let offset = 0;
            for (const [key, size] of entries) {
                const bytes = req.body.subarray(offset, offset + size);
                offset += size;
                if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== key.slice(7, 71)) {
                    return res.status(400).send('Incorrect asset size or digest');
                }
            }
            if (offset !== req.body.length) return res.sendStatus(400);

            const staged = new Map();
            let status = 200;
            offset = 0;
            try {
                for (const [key, size] of entries) {
                    const temp = path.join(directory, '.upload-' + randomUUID());
                    staged.set(key, temp);
                    await fs.writeFile(temp, req.body.subarray(offset, offset + size), { flag: 'wx', mode: 0o600 });
                    offset += size;
                }
                if (!await shared.publishAssets(req, staged)) status = 412;
            } catch (error) {
                if (error.code !== 'ENOSPC' && error.code !== 'EDQUOT') throw error;
                status = 507;
            } finally {
                for (const temp of staged.values()) await fs.rm(temp, { force: true });
            }
            if (status === 412) return res.status(412).end();
            if (status === 507) return res.sendStatus(507);
            res.json({ saved: entries.length });
        }
    };
};

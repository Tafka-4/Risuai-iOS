const { randomUUID } = require('node:crypto');
const { readdirSync, rmSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const maxFile = 2 * 1024 ** 3;
const idleMs = 10 * 60_000;
const prefix = '.upload-';

// Register before body parsers. Only authenticated storage writes get the larger
// limit, and no partial file is ever published under a storage key.
module.exports = function storageWrite(directory, shared) {
    const uploads = new Map();
    for (const name of readdirSync(directory)) {
        if (/^\.upload-[a-f0-9-]{36}$/.test(name)) rmSync(path.join(directory, name), { force: true });
    }

    async function discard(upload) {
        if (upload.id) uploads.delete(upload.id);
        await fs.rm(upload.file, { force: true });
    }

    return async (req, res) => {
        const reject = (status, error, code) => {
            req.resume();
            res.status(status).json({ error, code });
        };
        const tooLarge = () => reject(413, 'Storage writes are limited to 2 GiB per file.', 'PAYLOAD_TOO_LARGE');
        if (!req.is('application/octet-stream') || (req.headers['content-encoding'] || 'identity') !== 'identity') {
            return reject(415, 'Expected uncompressed binary storage data');
        }
        const length = Number(req.headers['content-length']);
        if (length > maxFile) return tooLarge();
        const range = req.headers['content-range'];
        let start = 0;
        let end = length;
        let total = length;
        let id;
        if (range !== undefined) {
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
            const uploadId = req.headers['upload-id'];
            if (!match || !/^[a-f0-9-]{36}$/i.test(uploadId)) return reject(400, 'Invalid upload range or ID');
            start = Number(match[1]);
            end = Number(match[2]) + 1;
            total = Number(match[3]);
            if (total > maxFile) return tooLarge();
            if (start >= end || end > total || (Number.isFinite(length) && length !== end - start)) {
                return reject(400, 'Invalid upload range');
            }
            id = `${res.locals.deviceKey}:${uploadId}`;
        }
        // For a multipart upload only the final part supplies the destination.
        // This lets the client derive the asset's content hash in a single pass.
        const final = !id || end === total;
        const name = req.headers['file-path'];
        if (final ? !name || !/^[0-9a-f]+$/i.test(name) : name !== undefined) {
            return reject(400, 'Invalid storage path');
        }
        const revision = req.headers['if-match'];
        let upload = id && uploads.get(id);
        if (upload) {
            if (upload.busy || upload.offset !== start || upload.total !== total || upload.revision !== revision) {
                return reject(409, 'Upload does not match the pending file');
            }
            clearTimeout(upload.timer);
        } else {
            if (start !== 0) return reject(409, 'Upload expired or missing');
            upload = { id, total, revision, file: path.join(directory, prefix + randomUUID()) };
            if (id) uploads.set(id, upload);
        }
        upload.busy = true;
        let offset = start;
        async function* blocks() {
            for await (const block of req.iterator({ destroyOnReturn: false })) {
                offset += block.length;
                if (offset > maxFile || offset > end) return;
                yield block;
            }
        }
        try {
            await fs.writeFile(upload.file, blocks(), { flag: start ? 'a' : 'wx', mode: 0o600 });
            if (offset > maxFile) return tooLarge();
            if (!req.complete || (Number.isFinite(end) && offset !== end)) return reject(400, 'Incomplete storage write');
            if (!final) {
                upload.offset = offset;
                upload.busy = false;
                upload.timer = setTimeout(() => discard(upload).catch(console.error), idleMs).unref();
                return res.status(202).json({ received: offset });
            }
            if (shared) return await shared.commit(req, res, name, upload.file);
            await fs.rename(upload.file, path.join(directory, name));
            res.json({ success: true });
        } catch (error) {
            if (req.aborted) return;
            const code = error.code || 'WRITE_FAILED';
            console.error('[Storage] Write failed:', code);
            reject(code === 'ENOSPC' || code === 'EDQUOT' ? 507 : 500, 'Failed to write storage item', code);
        } finally {
            if (upload.busy) await discard(upload);
        }
    };
};

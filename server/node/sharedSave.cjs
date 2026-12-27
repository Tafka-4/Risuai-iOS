const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');

const key = (name) => Buffer.from(name).toString('hex');
const databaseKey = key('database/database.bin');
const revisionOf = (bytes) => `"${crypto.hash('sha256', bytes)}"`;

// One Node process owns the save directory. Never serve a revision separately from its bytes.
module.exports = function sharedSave(directory) {
    const database = path.join(directory, databaseKey);
    const empty = '"empty"';
    let revision = existsSync(database) ? revisionOf(readFileSync(database)) : empty;
    let tail = Promise.resolve();
    function exclusive(operation) {
        const result = tail.then(operation);
        tail = result.catch(() => {});
        return result;
    }

    async function replace(file, content) {
        const temp = path.join(directory, `.pending-${crypto.randomUUID()}`);
        try {
            await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
            if (file === database && revision !== empty) {
                // Existing backup picker/retention uses timestamps in tenths of a second.
                const backup = key(`database/dbbackup-${Math.floor(Date.now() / 100)}.bin`);
                try {
                    await fs.link(database, path.join(directory, backup));
                } catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                }
            }
            await fs.rename(temp, file);
        } finally {
            await fs.rm(temp, { force: true });
        }
    }

    return {
        databaseKey,
        read: (req, res) =>
            exclusive(async () => {
                res.set('Cache-Control', 'private, no-store');
                res.set('ETag', revision);
                if (req.headers['if-none-match'] === revision) return res.status(304).end();
                res.type('application/octet-stream');
                res.end(revision === empty ? undefined : await fs.readFile(database));
            }),
        write: (req, res, name, content) =>
            exclusive(async () => {
                const main = name === databaseKey;
                const next = main ? revisionOf(content) : null;
                // A lost response can cause a client to retry the exact same snapshot.
                if (next !== revision) {
                    if (req.headers['if-match'] !== revision) return res.status(412).end();
                    await replace(path.join(directory, name), content);
                    if (main) revision = next;
                }
                if (main) res.set('ETag', revision);
                res.json({ success: true });
            }),
        remove: (req, res, names) =>
            exclusive(async () => {
                if (names.includes(databaseKey)) return res.status(400).end();
                if (req.headers['if-match'] !== revision) return res.status(412).end();
                for (const name of names) await fs.rm(path.join(directory, name), { force: true });
                res.json({ success: true });
            })
    };
};

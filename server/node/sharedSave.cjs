const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { existsSync, createReadStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');

const key = (name) => Buffer.from(name).toString('hex');
const databaseKey = key('database/database.bin');
async function revisionOf(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return `"${hash.digest('hex')}"`;
}

// One Node process owns the save directory. Never serve a revision separately from its bytes.
module.exports = function sharedSave(directory) {
    const database = path.join(directory, databaseKey);
    const empty = '"empty"';
    let revision = empty;
    let tail = existsSync(database) ? revisionOf(database).then((value) => { revision = value; }) : Promise.resolve();
    function exclusive(operation) {
        const result = tail.then(operation);
        tail = result.catch(() => {});
        return result;
    }

    async function backupDatabase() {
        // Existing backup picker/retention uses timestamps in tenths of a second.
        const backup = key(`database/dbbackup-${Math.floor(Date.now() / 100)}.bin`);
        try {
            await fs.link(database, path.join(directory, backup));
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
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
                if (revision === empty) return res.end();
                await pipeline(createReadStream(database), res);
            }),
        matches: req => exclusive(() => req.headers['if-match'] === revision),
        publishAssets: (req, staged) =>
            exclusive(async () => {
                if (req.headers['if-match'] !== revision) return false;
                for (const [asset, temp] of staged) {
                    await fs.rename(temp, path.join(directory, key(asset)));
                    staged.delete(asset);
                }
                return true;
            }),
        async commit(req, res, name, temp) {
            const main = name === databaseKey;
            const next = main ? await revisionOf(temp) : null;
            // Only publication is serialized. Recheck the revision after the entire upload.
            return exclusive(async () => {
                if (next !== revision) {
                    if (req.headers['if-match'] !== revision) return res.status(412).end();
                    if (main && revision !== empty) await backupDatabase();
                    await fs.rename(temp, path.join(directory, name));
                    if (main) revision = next;
                }
                if (main) res.set('ETag', revision);
                res.json({ success: true });
            });
        },
        remove: (req, res, names) =>
            exclusive(async () => {
                if (names.includes(databaseKey)) return res.status(400).end();
                if (req.headers['if-match'] !== revision) return res.status(412).end();
                for (const name of names) await fs.rm(path.join(directory, name), { force: true });
                res.json({ success: true });
            })
    };
};

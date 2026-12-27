const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const scrypt = require('node:util').promisify(crypto.scrypt);

// Login clients already submit SHA-256 hex. Store a salted verifier of that value,
// not the reusable login value, when a user sets or changes their password.
async function makeVerifier(digest) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = await scrypt(digest, salt, 32);
    return { salt, hash: hash.toString('hex') };
}

async function matches(verifier, digest) {
    const expected = Buffer.from(verifier.hash);
    const actual = verifier.salt ? (await scrypt(digest, verifier.salt, 32)).toString('hex') : digest;
    const value = Buffer.from(actual);
    return value.length === expected.length && crypto.timingSafeEqual(value, expected);
}

module.exports = function passwordStore(directory) {
    const file = path.join(directory, '__password');
    const legacyKeys = path.join(directory, '__known_public_key_hashes.json');
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    let record = null;
    if (raw.startsWith('{')) {
        record = JSON.parse(raw);
    } else if (raw) {
        // Until rotation, existing installations keep their registered browsers.
        const keys = fs.existsSync(legacyKeys) ? JSON.parse(fs.readFileSync(legacyKeys, 'utf8')) : [];
        record = { verifier: { hash: raw }, keys };
    }
    let challenge = crypto.randomUUID();

    // A single rename commits both password and authorized keys, including on restart.
    function commit(next) {
        const temporary = `${file}.${crypto.randomUUID()}`;
        try {
            fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
        record = next;
    }

    function retireLegacyKeys() {
        try {
            fs.rmSync(legacyKeys, { force: true });
        } catch (error) {
            console.error('[Server] Could not retire legacy device registry:', error.code);
        }
    }

    return {
        get configured() { return !!record; },
        get challenge() { return challenge; },
        knows(key) { return record?.keys.includes(key) ?? false; },
        async setup(digest) {
            const verifier = await makeVerifier(digest);
            if (record) return false;
            commit({ verifier, keys: [] });
            retireLegacyKeys();
            return true;
        },
        async login(digest, key) {
            const verifier = record?.verifier;
            if (!verifier || !await matches(verifier, digest) || record.verifier !== verifier) return false;
            if (!record.keys.includes(key)) commit({ verifier, keys: [...record.keys, key] });
            return true;
        },
        async change(key, proof, password) {
            const nonce = challenge;
            if (!record?.keys.includes(key) || !proof) return 'unauthorized';
            if (typeof password !== 'string' || password.trim().length < 12 || password.length > 256) return 'invalid';
            if (proof !== crypto.hash('sha256', nonce + password)) return 'unauthorized';
            const digest = crypto.hash('sha256', password);
            if (await matches(record.verifier, digest)) return 'unchanged';
            const verifier = await makeVerifier(digest);
            // Concurrent rotations cannot both win, even from two tabs of one browser.
            if (nonce !== challenge) return 'unauthorized';
            commit({ verifier, keys: [key] });
            challenge = crypto.randomUUID();
            retireLegacyKeys();
            return 'success';
        }
    };
};

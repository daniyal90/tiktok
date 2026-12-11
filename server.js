const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { TikTokBridge } = require('./tiktok-bridge');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const FONTS_DIR = path.join(ROOT, 'fonts');
const VRM_DIR = path.join(ROOT, 'vrm');
const LAYOUT_FILE = path.join(ROOT, 'layout.json');
const AVATAR_CONFIG_FILE = path.join(ROOT, 'avatar-config.json');

const ADMIN_AUTH_FILE = path.join(ROOT, '.livegifter-admin-auth.json');
const ADMIN_SESSION_COOKIE = 'lg_admin_session';
const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;
const adminLoginAttempts = new Map();

const CACHE_TTL_MS = 30 * 60 * 1000;
const avatarUrlCache = new Map();
const inFlightAvatarLookups = new Map();

const avatarCdnFallbacks = new Map([
    [
        'hanivlogs251',
        'https://p16-common-sign.tiktokcdn.com/tos-maliva-avt-0068/13954e7ac477a8e9b47a9e00daef12e9~tplv-tiktokx-cropcenter:1080:1080.jpeg?dr=14579&refresh_token=eb54198d&x-expires=1797098400&x-signature=r1nJImZehEUX2BSlWI0YbWVS43o%3D&t=4d5b0474&ps=13740610&shp=a5d48078&shcp=81f88b70&idc=my'
    ],
    [
        'clipperscreator5',
        'https://p19-common-sign.tiktokcdn-us.com/tos-alisg-avt-0068/875d186f82f58decca26f60f02166220~tplv-tiktokx-cropcenter:1080:1080.webp?dr=9640&refresh_token=058332b4&x-expires=1797098400&x-signature=mZ3br6zVQCo2%2FVOwelpSkDadPPg%3D&t=4d5b0474&ps=13740610&shp=a5d48078&shcp=2472a6c6&idc=useast8'
    ]
]);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token');

    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }

    next();
});

let eventsQueue = [];
let cursorId = 1;

function pushToQueue(evt) {
    eventsQueue.push({
        id: Date.now() + Math.floor(Math.random() * 1000),
        ...evt
    });
}

function normalizeUsername(raw, fallback = 'daniyal49ala') {
    let value = String(raw || '').trim();

    if (/^https?:\/\//i.test(value)) {
        try {
            const parsed = new URL(value);

            if (!/(^|\.)tiktok\.com$/i.test(parsed.hostname)) {
                return fallback;
            }

            value = parsed.pathname.match(/\/@([^/]+)/)?.[1] || '';
        } catch (_) {
            return fallback;
        }
    }

    let decoded = value;

    try {
        decoded = decodeURIComponent(value);
    } catch (_) {
        return fallback;
    }

    const cleaned = decoded
        .replace(/^@+/, '')
        .split(/[/?#\s]/, 1)[0]
        .trim()
        .toLowerCase();

    return cleaned || fallback;
}

function loadJsonSafe(filePath, fallbackObj = {}) {
    try {
        if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');

            if (raw.trim()) {
                return JSON.parse(raw);
            }
        }
    } catch (err) {
        console.error(`Failed to read ${path.basename(filePath)}:`, err.message);
    }

    return fallbackObj;
}

function saveJsonSafe(filePath, payload) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
        return true;
    } catch (err) {
        console.error(`Failed to write ${path.basename(filePath)}:`, err.message);
        return false;
    }
}

function loadLayout() {
    return loadJsonSafe(LAYOUT_FILE, {});
}

function saveLayout(payload) {
    return saveJsonSafe(LAYOUT_FILE, payload);
}

function loadAvatarConfig() {
    return loadJsonSafe(AVATAR_CONFIG_FILE, {});
}

function saveAvatarConfig(payload) {
    return saveJsonSafe(AVATAR_CONFIG_FILE, payload);
}

function findMediaFile(relOrName) {
    const normalizedRel = String(relOrName || '').replace(/^\/+/, '');
    const cleanName = path.basename(normalizedRel);

    if (!cleanName) return null;

    const candidates = [
        path.join(ROOT, normalizedRel),
        path.join(ROOT, cleanName),
        path.join(ROOT, 'media', cleanName),
        path.join(ROOT, 'videos', cleanName),
        path.join(ROOT, 'gifts', cleanName),
        path.join(ROOT, 'assets', cleanName),
        path.join(ROOT, 'public', cleanName),
        path.join(ROOT, 'image', cleanName),
        path.join(ROOT, 'autogift', cleanName)
    ];

    for (const p of candidates) {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            return p;
        }
    }

    return null;
}

function unescapeUrlValue(val) {
    if (typeof val !== 'string') return '';

    let out = val.trim();

    if (!out) return '';

    try {
        if (out.startsWith('"') && out.endsWith('"')) {
            out = JSON.parse(out);
        }
    } catch (_) { }

    return out
        .replace(/\\u002F/gi, '/')
        .replace(/\\u0026/gi, '&')
        .replace(/\\\//g, '/')
        .trim();
}

function isValidHttpImageUrl(candidate) {
    const cleaned = unescapeUrlValue(candidate);

    return /^https?:\/\//i.test(cleaned) ? cleaned : '';
}

function extractAvatarFromStructure(node, depth = 0) {
    if (!node || depth > 12) return '';

    if (typeof node === 'string') {
        const trimmed = node.trim();

        if (
            (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
            (trimmed.startsWith('[') && trimmed.endsWith(']'))
        ) {
            try {
                return extractAvatarFromStructure(JSON.parse(trimmed), depth + 1);
            } catch (_) { }
        }

        return '';
    }

    if (Array.isArray(node)) {
        for (const item of node) {
            const found = extractAvatarFromStructure(item, depth + 1);

            if (found) return found;
        }

        return '';
    }

    if (typeof node === 'object') {
        const priorityKeys = [
            'avatarLarger',
            'avatarMedium',
            'avatarThumb',
            'avatar_larger',
            'avatar_medium',
            'avatar_thumb',
            'avatarUrl',
            'avatar_url',
            'thumbnail_url'
        ];

        for (const key of priorityKeys) {
            if (Object.prototype.hasOwnProperty.call(node, key)) {
                const val = node[key];

                if (typeof val === 'string') {
                    const valid = isValidHttpImageUrl(val);

                    if (valid) return valid;
                } else if (Array.isArray(val)) {
                    for (const u of val) {
                        const valid = isValidHttpImageUrl(u);

                        if (valid) return valid;
                    }
                } else if (val && typeof val === 'object') {
                    const nested = extractAvatarFromStructure(val, depth + 1);

                    if (nested) return nested;
                }
            }
        }

        for (const k of Object.keys(node)) {
            const found = extractAvatarFromStructure(node[k], depth + 1);

            if (found) return found;
        }
    }

    return '';
}

function extractAvatarFromProfileHtml(html) {
    if (typeof html !== 'string' || !html) return '';

    const scriptPattern =
        /<script\b(?=[^>]*\bid\s*=\s*["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'])[^>]*>([\s\S]*?)<\/script>/i;

    const match = html.match(scriptPattern);

    if (match && match[1]) {
        try {
            const jsonText = match[1].trim();
            const data = JSON.parse(jsonText);
            const scope = data.__DEFAULT_SCOPE__ || data;
            const detail = scope['webapp.user-detail'];
            const userInfo = detail && detail.userInfo;
            const user = userInfo && userInfo.user;

            if (user) {
                const direct =
                    isValidHttpImageUrl(user.avatarLarger) ||
                    isValidHttpImageUrl(user.avatarMedium) ||
                    isValidHttpImageUrl(user.avatarThumb);

                if (direct) return direct;
            }

            const recursive = extractAvatarFromStructure(data);

            if (recursive) return recursive;
        } catch (_) {
        }
    }

    const metaPatterns = [
        /<meta\b[^>]*(?:property|name)\s*=\s*["']og:image["'][^>]*content\s*=\s*["']([^"']+)["']/i,
        /<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*(?:property|name)\s*=\s*["']og:image["']/i
    ];

    for (const pattern of metaPatterns) {
        const meta = html.match(pattern);

        if (meta && meta[1]) {
            const url = isValidHttpImageUrl(meta[1]);

            if (url) return url;
        }
    }

    const avatarMatch =
        html.match(/"avatarLarger"\s*:\s*"((?:\\.|[^"\\])+)"/i) ||
        html.match(/"avatarMedium"\s*:\s*"((?:\\.|[^"\\])+)"/i) ||
        html.match(/"avatarThumb"\s*:\s*"((?:\\.|[^"\\])+)"/i);

    return avatarMatch && avatarMatch[1]
        ? isValidHttpImageUrl(avatarMatch[1])
        : '';
}

async function fetchTextWithTimeout(url, headers = {}, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const resp = await fetch(url, {
            signal: controller.signal,
            redirect: 'follow',
            headers
        });

        if (!resp.ok) return null;

        return await resp.text();
    } catch (_) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function resolveRemoteAvatarUrl(username) {
    const user = normalizeUsername(username, '');

    if (!user) return '';

    const cached = avatarUrlCache.get(user);

    if (cached && Date.now() - cached.ts < CACHE_TTL_MS && cached.url) {
        return cached.url;
    }

    if (inFlightAvatarLookups.has(user)) {
        return inFlightAvatarLookups.get(user);
    }

    const lookupPromise = (async () => {
        const browserHeaders = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9'
        };

        const steadyApiKey = String(process.env.STEADYAPI_KEY || '').trim();

        if (steadyApiKey) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);

            try {
                const apiUrl =
                    `https://api.steadyapi.com/v1/tiktok/user/info?username=${encodeURIComponent(user)}`;

                const response = await fetch(apiUrl, {
                    method: 'GET',
                    signal: controller.signal,
                    redirect: 'follow',
                    headers: {
                        'Authorization': `Bearer ${steadyApiKey}`,
                        'Accept': 'application/json',
                        'User-Agent': browserHeaders['User-Agent']
                    }
                });

                const raw = await response.text();

                if (response.ok) {
                    let payload;

                    try {
                        payload = JSON.parse(raw);
                    } catch (_) {
                        payload = null;
                    }

                    const body = payload && (
                        payload.body ||
                        (payload.data && (payload.data.user || payload.data)) ||
                        payload.user ||
                        payload
                    );

                    const avatar = body && (
                        isValidHttpImageUrl(body.avatar) ||
                        isValidHttpImageUrl(body.avatarLarger) ||
                        isValidHttpImageUrl(body.avatarMedium) ||
                        isValidHttpImageUrl(body.avatarThumb) ||
                        isValidHttpImageUrl(body.avatar_url) ||
                        isValidHttpImageUrl(body.avatarUrl)
                    );

                    if (avatar) {
                        avatarUrlCache.set(user, {
                            url: avatar,
                            ts: Date.now()
                        });

                        return avatar;
                    }

                    console.warn('SteadyAPI returned no usable avatar for @' + user);
                } else {
                    console.warn(`SteadyAPI returned HTTP ${response.status} for @${user}`);
                }
            } catch (err) {
                console.warn('SteadyAPI lookup failed:', err.message);
            } finally {
                clearTimeout(timer);
            }
        }

        const mobileHeaders = {
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9'
        };

        const pageCandidates = [
            {
                url: `https://www.tiktok.com/@${encodeURIComponent(user)}`,
                headers: browserHeaders
            },
            {
                url: `https://www.tiktok.com/@${encodeURIComponent(user)}?lang=en`,
                headers: browserHeaders
            },
            {
                url: `https://m.tiktok.com/@${encodeURIComponent(user)}`,
                headers: mobileHeaders
            }
        ];

        for (const target of pageCandidates) {
            const html = await fetchTextWithTimeout(
                target.url,
                target.headers,
                8000
            );

            if (!html) continue;

            const extracted = extractAvatarFromProfileHtml(html);

            if (extracted) {
                avatarUrlCache.set(user, {
                    url: extracted,
                    ts: Date.now()
                });

                return extracted;
            }
        }

        try {
            const oembedUrl =
                `https://www.tiktok.com/oembed?url=${encodeURIComponent(`https://www.tiktok.com/@${user}`)}`;

            const oembedRaw = await fetchTextWithTimeout(
                oembedUrl,
                browserHeaders,
                5000
            );

            if (oembedRaw) {
                const parsed = JSON.parse(oembedRaw);
                const avatar = isValidHttpImageUrl(parsed.thumbnail_url || '');

                if (avatar) {
                    avatarUrlCache.set(user, {
                        url: avatar,
                        ts: Date.now()
                    });

                    return avatar;
                }
            }
        } catch (_) {
        }

        const knownCdnAvatar = isValidHttpImageUrl(
            avatarCdnFallbacks.get(user)
        );

        if (knownCdnAvatar) {
            avatarUrlCache.set(user, {
                url: knownCdnAvatar,
                ts: Date.now()
            });

            return knownCdnAvatar;
        }

        try {
            const unavatarUrl =
                `https://unavatar.io/tiktok/${encodeURIComponent(user)}`;

            avatarUrlCache.set(user, {
                url: unavatarUrl,
                ts: Date.now()
            });

            return unavatarUrl;
        } catch (err) {
            console.warn('Unavatar lookup failed:', err.message);
        }

        return '';
    })();

    inFlightAvatarLookups.set(user, lookupPromise);

    try {
        return await lookupPromise;
    } finally {
        inFlightAvatarLookups.delete(user);
    }
} async function fetchValidatedImageBytes(imageUrl, timeoutMs = 7000) {
    const validUrl = isValidHttpImageUrl(imageUrl);
    if (!validUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const resp = await fetch(validUrl, {
            signal: controller.signal,
            redirect: 'follow',
            headers: {
                'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                Referer: 'https://www.tiktok.com/',
                Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
            }
        });

        if (!resp.ok) return null;

        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        if (!contentType.startsWith('image/')) return null;

        const buf = Buffer.from(await resp.arrayBuffer());
        if (!buf.length || buf.length < 128) return null;

        return {
            buffer: buf,
            contentType: contentType.split(';')[0].trim()
        };
    } catch (_) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

app.get('/manifest.json', (req, res) => {
    const localManifest = path.join(ROOT, 'manifest.json');

    if (fs.existsSync(localManifest)) {
        res.setHeader('Content-Type', 'application/manifest+json');
        return res.sendFile(localManifest);
    }

    res.setHeader('Content-Type', 'application/manifest+json');

    return res.status(200).json({
        name: 'LiveGifter Local',
        short_name: 'LiveGifter',
        start_url: '/mode1.html?mode=host',
        display: 'standalone'
    });
});

app.get('/giftpanel/gifts.json', (req, res) => {
    const filePath = path.join(ROOT, 'giftpanel', 'gifts.json');

    if (fs.existsSync(filePath)) {
        return res.sendFile(filePath);
    }

    return res.status(200).json({
        ok: true,
        gifts: []
    });
});

app.use('/image', (req, res) => {
    const targetPath = path.join(ROOT, 'image', req.path);

    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
        return res.sendFile(targetPath);
    }

    return res.status(204).end();
});

app.use('/autogift', (req, res) => {
    const targetPath = path.join(ROOT, 'autogift', req.path);

    if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
        return res.sendFile(targetPath);
    }

    return res.status(204).end();
});

app.get(/.*TikTokSans.*\.(ttf|woff2?)$/i, (req, res) => {
    const cleanName = path.basename(req.path);

    const candidates = [
        path.join(ROOT, 'TikTok_Sans', 'static', cleanName),
        path.join(ROOT, 'TikTok_Sans', cleanName),
        path.join(FONTS_DIR, 'static', cleanName),
        path.join(FONTS_DIR, cleanName)
    ];

    for (const p of candidates) {
        if (fs.existsSync(p) && fs.statSync(p).isFile()) {
            return res.sendFile(p);
        }
    }

    return res.status(204).end();
});

// ADMIN AUTHENTICATION

function readAdminAuth() {
    try {
        if (!fs.existsSync(ADMIN_AUTH_FILE)) return null;

        return JSON.parse(fs.readFileSync(ADMIN_AUTH_FILE, 'utf8'));
    } catch (err) {
        console.error('Failed to read admin auth config:', err.message);
        return null;
    }
}

function writeAdminAuth(config) {
    const tempFile = `${ADMIN_AUTH_FILE}.tmp`;

    fs.writeFileSync(
        tempFile,
        JSON.stringify(config, null, 2),
        { encoding: 'utf8', mode: 0o600 }
    );

    fs.renameSync(tempFile, ADMIN_AUTH_FILE);

    try {
        fs.chmodSync(ADMIN_AUTH_FILE, 0o600);
    } catch (_) { }
}

function safeEqualText(a, b) {
    const left = Buffer.from(String(a || ''));
    const right = Buffer.from(String(b || ''));

    return left.length === right.length &&
        crypto.timingSafeEqual(left, right);
}

function makeAdminSession(config, username) {
    const payload = Buffer.from(JSON.stringify({
        username,
        exp: Math.floor(Date.now() / 1000) + ADMIN_SESSION_TTL_SECONDS
    })).toString('base64url');

    const signature = crypto
        .createHmac('sha256', config.sessionSecret)
        .update(payload)
        .digest('base64url');

    return `${payload}.${signature}`;
}

function verifyAdminSession(req) {
    const config = readAdminAuth();

    if (!config || !config.sessionSecret || !config.username) {
        return false;
    }

    const cookieHeader = req.headers.cookie || '';

    const cookie = cookieHeader.split(';')
        .map(part => part.trim())
        .find(part => part.startsWith(`${ADMIN_SESSION_COOKIE}=`));

    if (!cookie) return false;

    let token = '';

    try {
        token = decodeURIComponent(
            cookie.slice(ADMIN_SESSION_COOKIE.length + 1)
        );
    } catch (_) {
        return false;
    }

    const parts = token.split('.');

    if (parts.length !== 2) return false;

    const expected = crypto
        .createHmac('sha256', config.sessionSecret)
        .update(parts[0])
        .digest('base64url');

    if (!safeEqualText(parts[1], expected)) return false;

    try {
        const payload = JSON.parse(
            Buffer.from(parts[0], 'base64url').toString('utf8')
        );

        return payload.username === config.username &&
            Number(payload.exp) > Math.floor(Date.now() / 1000);
    } catch (_) {
        return false;
    }
}

function setAdminSessionCookie(req, res, token) {
    const secure = req.secure ||
        req.headers['x-forwarded-proto'] === 'https';

    res.setHeader(
        'Set-Cookie',
        `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`
    );
}

function clearAdminSessionCookie(req, res) {
    const secure = req.secure ||
        req.headers['x-forwarded-proto'] === 'https';

    res.setHeader(
        'Set-Cookie',
        `${ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
    );
}

function requireAdmin(req, res, next) {
    if (!verifyAdminSession(req)) {
        return res.status(401).json({
            ok: false,
            error: 'Admin login required.'
        });
    }

    next();
}

app.get('/admin', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');

    return res.sendFile(path.join(ROOT, 'admin.html'));
});

app.get('/api/admin/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    const config = readAdminAuth();

    return res.json({
        ok: true,
        setupRequired: !config || !config.passwordHash || !config.username,
        authenticated: verifyAdminSession(req)
    });
});

app.post('/api/admin/setup', (req, res) => {
    if (readAdminAuth()) {
        return res.status(409).json({
            ok: false,
            error: 'Admin account is already configured.'
        });
    }

    const configuredSetupKey = String(process.env.ADMIN_SETUP_KEY || '');
    const remoteAddress = String(
        req.socket && req.socket.remoteAddress || ''
    );

    const isLoopback =
        remoteAddress === '127.0.0.1' ||
        remoteAddress === '::1' ||
        remoteAddress === '::ffff:127.0.0.1';

    if (configuredSetupKey) {
        if (!safeEqualText(
            String(req.body && req.body.setupKey || ''),
            configuredSetupKey
        )) {
            return res.status(403).json({
                ok: false,
                error: 'Invalid setup key.'
            });
        }
    } else if (!isLoopback) {
        return res.status(503).json({
            ok: false,
            error: 'Remote setup is disabled. Set ADMIN_SETUP_KEY in your hosting environment, then enter it here.'
        });
    }

    const username = String(
        req.body && req.body.username || ''
    ).trim();

    const password = String(
        req.body && req.body.password || ''
    );

    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
        return res.status(400).json({
            ok: false,
            error: 'Username must be 3–32 characters (letters, numbers, dot, underscore or hyphen).'
        });
    }

    if (password.length < 12 || password.length > 200) {
        return res.status(400).json({
            ok: false,
            error: 'Password must be between 12 and 200 characters.'
        });
    }

    try {
        const salt = crypto.randomBytes(16).toString('hex');

        const passwordHash = crypto
            .scryptSync(password, salt, 64)
            .toString('hex');

        const config = {
            username,
            salt,
            passwordHash,
            sessionSecret: crypto.randomBytes(32).toString('hex'),
            createdAt: new Date().toISOString()
        };

        writeAdminAuth(config);

        setAdminSessionCookie(
            req,
            res,
            makeAdminSession(config, username)
        );

        return res.status(201).json({
            ok: true,
            username
        });
    } catch (err) {
        console.error('Admin setup failed:', err.message);

        return res.status(500).json({
            ok: false,
            error: 'Could not save admin account.'
        });
    }
});

app.post('/api/admin/login', (req, res) => {
    const config = readAdminAuth();

    if (!config || !config.passwordHash || !config.salt) {
        return res.status(409).json({
            ok: false,
            error: 'Complete admin setup first.'
        });
    }

    const loginIp = String(
        req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'
    );

    const now = Date.now();
    const priorAttempts = adminLoginAttempts.get(loginIp);

    if (priorAttempts && priorAttempts.blockedUntil > now) {
        res.setHeader(
            'Retry-After',
            String(Math.ceil((priorAttempts.blockedUntil - now) / 1000))
        );

        return res.status(429).json({
            ok: false,
            error: 'Too many login attempts. Try again in 15 minutes.'
        });
    }

    if (
        priorAttempts &&
        priorAttempts.windowStartedAt + 15 * 60 * 1000 <= now
    ) {
        adminLoginAttempts.delete(loginIp);
    }

    const username = String(
        req.body && req.body.username || ''
    ).trim();

    const password = String(
        req.body && req.body.password || ''
    );

    let suppliedHash = '';

    try {
        suppliedHash = crypto
            .scryptSync(password, config.salt, 64)
            .toString('hex');
    } catch (_) { }

    if (
        !safeEqualText(username, config.username) ||
        !safeEqualText(suppliedHash, config.passwordHash)
    ) {
        const previous = adminLoginAttempts.get(loginIp);

        const record = previous &&
            previous.windowStartedAt + 15 * 60 * 1000 > now
            ? previous
            : { count: 0, windowStartedAt: now, blockedUntil: 0 };

        record.count += 1;

        if (record.count >= 8) {
            record.blockedUntil = now + 15 * 60 * 1000;
        }

        adminLoginAttempts.set(loginIp, record);

        return res.status(401).json({
            ok: false,
            error: 'Incorrect username or password.'
        });
    }

    adminLoginAttempts.delete(loginIp);

    setAdminSessionCookie(
        req,
        res,
        makeAdminSession(config, config.username)
    );

    return res.json({
        ok: true,
        username: config.username
    });
});

app.post('/api/admin/logout', (req, res) => {
    clearAdminSessionCookie(req, res);

    return res.json({
        ok: true
    });
});

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
    const state = tiktokBridge.getState();

    return res.json({
        ok: true,
        admin: readAdminAuth().username,
        server: {
            status: 'running',
            uptimeSeconds: Math.floor(process.uptime())
        },
        tiktok: {
            username: normalizeUsername(state.username, 'daniyal49ala'),
            isLive: !!state.isLive,
            status: state.status || 'offline_standby'
        },
        avatar: {
            cachedProfiles: avatarUrlCache.size
        },
        events: {
            queued: eventsQueue.length
        }
    });
});

app.use(express.static(ROOT)); if (fs.existsSync(FONTS_DIR)) {
    app.use('/TikTok_Sans', express.static(FONTS_DIR));
    app.use('/TikTok_Sans/static', express.static(FONTS_DIR));
}

if (fs.existsSync(VRM_DIR)) {
    app.use('/vrm', express.static(VRM_DIR));
}

const tiktokBridge = new TikTokBridge((evt) => {
    pushToQueue(evt);
});

app.get('/mode1-hd.html', (req, res) => {
    const hdPath = path.join(ROOT, 'mode1-hd.html');
    const m1Path = path.join(ROOT, 'mode1.html');

    if (fs.existsSync(hdPath)) {
        return res.sendFile(hdPath);
    }

    return res.sendFile(m1Path);
});

app.get('/api/health', (req, res) => {
    res.status(200).json({
        ok: true,
        status: 'running'
    });
});

app.get('/api/auth/csrf', (req, res) => {
    res.status(200).json({
        ok: true,
        csrfToken: 'local-csrf-token'
    });
});

app.get('/api/auth/status', (req, res) => {
    const state = tiktokBridge.getState();
    const activeUser = normalizeUsername(state.username, 'daniyal49ala');

    res.status(200).json({
        ok: true,
        authenticated: true,
        loggedIn: true,
        user: {
            id: 'local-host-1',
            username: activeUser,
            displayName: activeUser,
            role: 'host'
        }
    });
});

app.get('/api/avatar/config', (req, res) => {
    const cfg = loadAvatarConfig();

    res.status(200).json({
        ok: true,
        config: cfg
    });
});

app.post('/api/avatar/set-url', (req, res) => {
    const rawUrl =
        req.body && typeof req.body.avatarUrl === 'string'
            ? req.body.avatarUrl.trim()
            : '';

    if (!rawUrl) {
        return res.status(400).json({
            ok: false,
            error: 'avatarUrl is required'
        });
    }

    saveAvatarConfig({
        avatarUrl: rawUrl,
        updatedAt: new Date().toISOString()
    });

    return res.status(200).json({
        ok: true,
        avatarUrl: rawUrl
    });
});

app.post('/api/avatar/reset', (req, res) => {
    saveAvatarConfig({});
    avatarUrlCache.clear();

    return res.status(200).json({
        ok: true,
        reset: true
    });
});

app.get('/api/profile', (req, res) => {
    const state = tiktokBridge.getState();
    const activeName = normalizeUsername(state.username, 'daniyal49ala');

    const avatarUrl =
        `/api/tiktok/avatar?username=${encodeURIComponent(activeName)}`;

    res.status(200).json({
        ok: true,
        profile: {
            username: activeName,
            uniqueId: activeName,
            nickname: activeName,
            displayName: activeName,
            avatarUrl,
            avatar: avatarUrl,
            isLive: !!state.isLive,
            status: state.status || 'offline_standby',
            bio: state.isLive
                ? 'TikTok LIVE connected'
                : 'Host standby (offline mode)'
        }
    });
});

app.get('/api/tiktok/avatar', async (req, res) => {
    const rawUser = String(req.query.username || '').trim();
    const cleanUser = normalizeUsername(rawUser, '');

    if (!cleanUser || !/^[a-z0-9._]{2,24}$/.test(cleanUser)) {
        return res.status(400).json({
            ok: false,
            error: 'A valid TikTok username is required.'
        });
    }

    try {
        const remoteAvatar = await resolveRemoteAvatarUrl(cleanUser);

        if (!remoteAvatar) {
            return res.status(404).json({
                ok: false,
                error: 'TikTok profile picture not found. The profile may be private or TikTok may be blocking the lookup.'
            });
        }

        const imgData = await fetchValidatedImageBytes(remoteAvatar);

        if (!imgData) {
            avatarUrlCache.delete(cleanUser);

            return res.status(502).json({
                ok: false,
                error: 'TikTok returned a profile picture that could not be loaded.'
            });
        }

        res.setHeader('Content-Type', imgData.contentType);

        res.setHeader(
            'Cache-Control',
            'public, max-age=3600, stale-while-revalidate=86400'
        );

        res.setHeader('X-Content-Type-Options', 'nosniff');

        return res.send(imgData.buffer);
    } catch (err) {
        console.error('TikTok avatar lookup failed:', err.message);

        return res.status(502).json({
            ok: false,
            error: 'TikTok profile picture lookup failed.'
        });
    }
});

// Profile lookup is independent of LIVE connection.
app.post('/api/tiktok/profile', async (req, res) => {
    const rawUser = req.body && (
        req.body.username ||
        req.body.handle ||
        req.body.uniqueId
    );

    const cleanUser = normalizeUsername(rawUser, '');

    if (!cleanUser || !/^[a-z0-9._]{2,24}$/.test(cleanUser)) {
        return res.status(400).json({
            ok: false,
            error: 'Enter a valid TikTok username.'
        });
    }

    try {
        const remoteAvatar = await resolveRemoteAvatarUrl(cleanUser);

        if (!remoteAvatar) {
            return res.status(404).json({
                ok: false,
                error: 'TikTok profile not found or profile picture unavailable.'
            });
        }

        const proxyAvatarUrl =
            `/api/tiktok/avatar?username=${encodeURIComponent(cleanUser)}`;

        return res.status(200).json({
            ok: true,
            profile: {
                username: cleanUser,
                uniqueId: cleanUser,
                nickname: cleanUser,
                displayName: cleanUser,
                avatarCdnUrl: proxyAvatarUrl,
                avatarUrl: proxyAvatarUrl,
                avatar: proxyAvatarUrl
            }
        });
    } catch (err) {
        console.error('TikTok profile lookup failed:', err.message);

        return res.status(502).json({
            ok: false,
            error: 'TikTok profile lookup failed.'
        });
    }
});

app.get(/^\/api\/protected-media\/(.+)$/, (req, res) => {
    const requested = req.params[0] || '';
    const found = findMediaFile(requested);

    if (!found) {
        return res.status(204).end();
    }

    if (found.endsWith('.webm')) {
        res.setHeader('Content-Type', 'video/webm');
    } else if (found.endsWith('.mp4')) {
        res.setHeader('Content-Type', 'video/mp4');
    }

    return res.sendFile(found);
});

app.get(/^\/api\/gift-assets\/(.+)$/, (req, res) => {
    const requested = req.params[0] || '';
    const found = findMediaFile(requested);

    if (!found) {
        return res.status(204).end();
    }

    return res.sendFile(found);
});

app.get('/api/gift-stream/:gift/manifest', (req, res) => {
    const giftName = String(req.params.gift || '').trim();

    const found =
        findMediaFile(`${giftName}.webm`) ||
        findMediaFile(`${giftName}.mp4`);

    const mediaUrl = found
        ? `/api/protected-media/${encodeURIComponent(path.basename(found))}`
        : '';

    res.status(200).json({
        ok: true,
        available: !!found,
        gift: giftName,
        url: mediaUrl,
        videoUrl: mediaUrl,
        manifestUrl: mediaUrl
    });
});

app.get('/api/room-events', (req, res) => {
    const batch = eventsQueue.splice(0, eventsQueue.length);

    res.status(200).json({
        ok: true,
        cursor: cursorId++,
        events: batch
    });
});

app.post('/api/room-events', (req, res) => {
    if (req.body && Object.keys(req.body).length > 0) {
        pushToQueue({
            type: 'command',
            ...req.body
        });
    }

    res.status(200).json({
        ok: true,
        sent: true
    });
});

app.post('/api/test-event', (req, res) => {
    const evt =
        req.body && Object.keys(req.body).length
            ? req.body
            : {
                type: 'gift',
                gift: 'lion',
                user: 'test_gifter',
                count: 1
            };

    pushToQueue(evt);

    res.status(200).json({
        ok: true,
        queued: evt
    });
});

app.get(['/api/tiktok/status', '/api/tiktok-live/status'], (req, res) => {
    res.status(200).json(tiktokBridge.getState());
});

app.post(
    [
        '/api/tiktok/connect',
        '/api/tiktok-live/connect',
        '/api/tiktok-live/live',
        '/api/tiktok-live/start'
    ],
    async (req, res) => {
        try {
            const rawUser =
                req.body &&
                (req.body.username || req.body.uniqueId || req.body.host);

            const username = normalizeUsername(
                rawUser,
                tiktokBridge.username || 'daniyal49ala'
            );

            const result = await tiktokBridge.connect(username);

            res.status(200).json(result);
        } catch (err) {
            res.status(200).json({
                ok: true,
                status: 'offline_standby',
                isLive: false,
                username: normalizeUsername(
                    req.body &&
                    (req.body.username || req.body.uniqueId || req.body.host),
                    tiktokBridge.username || 'daniyal49ala'
                ),
                error: err && err.message
                    ? err.message
                    : 'Offline standby mode'
            });
        }
    }
);

app.post(
    [
        '/api/tiktok/disconnect',
        '/api/tiktok-live/disconnect',
        '/api/tiktok-live/stop'
    ],
    async (req, res) => {
        const result = await tiktokBridge.disconnect();

        res.status(200).json(result);
    }
);

app.get(['/api/layout', '/layout'], (req, res) => {
    const key = req.query.key || 'default';

    res.status(200).json({
        ok: true,
        key,
        layout: loadLayout()
    });
});

app.post(['/api/layout', '/layout'], (req, res) => {
    const payload =
        req.body && req.body.layout
            ? req.body.layout
            : req.body || {};

    saveLayout(payload);

    res.status(200).json({
        ok: true,
        saved: true
    });
});

app.use(
    express.static(ROOT, {
        index: false
    })
);

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
    console.log(`  Mode 1:    http://localhost:${PORT}/mode1.html?mode=host`);
    console.log(`  Mode 1 HD: http://localhost:${PORT}/mode1-hd.html?mode=host`);
    console.log(`  Mode 2:    http://localhost:${PORT}/mode2.html?mode=remote`);
});

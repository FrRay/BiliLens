// bilibili-API-collect 的 WBI 混淆表
const WBI_MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

function md5Hex(text) {
    const bytes = new TextEncoder().encode(String(text));
    const total = (((bytes.length + 8) >> 6) + 1) * 64;
    const buffer = new Uint8Array(total);
    buffer.set(bytes);
    buffer[bytes.length] = 0x80;
    const view = new DataView(buffer.buffer);
    const bitLength = bytes.length * 8;
    view.setUint32(total - 8, bitLength >>> 0, true);
    view.setUint32(total - 4, Math.floor(bitLength / 0x100000000) >>> 0, true);

    const shifts = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const k = new Uint32Array(64);
    for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const m = new Uint32Array(16);
    for (let offset = 0; offset < total; offset += 64) {
        for (let i = 0; i < 16; i++) m[i] = view.getUint32(offset + i * 4, true);
        let a = a0, b = b0, c = c0, d = d0;
        for (let i = 0; i < 64; i++) {
            let f, g;
            if (i < 16) {
                f = (b & c) | (~b & d);
                g = i;
            } else if (i < 32) {
                f = (d & b) | (~d & c);
                g = (5 * i + 1) % 16;
            } else if (i < 48) {
                f = b ^ c ^ d;
                g = (3 * i + 5) % 16;
            } else {
                f = c ^ (b | ~d);
                g = (7 * i) % 16;
            }
            f = (f + a + k[i] + m[g]) >>> 0;
            const rotated = ((f << shifts[i]) | (f >>> (32 - shifts[i]))) >>> 0;
            a = d;
            d = c;
            c = b;
            b = (b + rotated) >>> 0;
        }
        a0 = (a0 + a) >>> 0;
        b0 = (b0 + b) >>> 0;
        c0 = (c0 + c) >>> 0;
        d0 = (d0 + d) >>> 0;
    }

    let hex = '';
    [a0, b0, c0, d0].forEach(word => {
        for (let i = 0; i < 4; i++) hex += ((word >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    });
    return hex;
}

function computeWbiMixinKey(imgKey, subKey) {
    const orig = imgKey + subKey;
    return WBI_MIXIN_KEY_ENC_TAB.map(index => orig[index] || '').join('').slice(0, 32);
}

let wbiMixinKeyCache = null;

export async function getWbiMixinKey(signal) {
    if (wbiMixinKeyCache && Date.now() - wbiMixinKeyCache.at < 10 * 60 * 1000) {
        return wbiMixinKeyCache.key;
    }
    const response = await fetch('https://api.bilibili.com/x/web-interface/nav', { signal, credentials: 'include' });
    if (!response.ok) throw new Error('WBI 密钥请求失败: HTTP ' + response.status);
    const json = await response.json();
    const imgUrl = json?.data?.wbi_img?.img_url || '';
    const subUrl = json?.data?.wbi_img?.sub_url || '';
    const pick = value => String(value).split('/').pop().split('.')[0];
    const imgKey = pick(imgUrl);
    const subKey = pick(subUrl);
    if (!imgKey || !subKey) throw new Error('未获取到 WBI 密钥');
    const key = computeWbiMixinKey(imgKey, subKey);
    wbiMixinKeyCache = { key, at: Date.now() };
    return key;
}

export function signWbiQuery(params, mixinKey) {
    const allParams = Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) });
    const query = Object.keys(allParams).sort().map(key => {
        const value = String(allParams[key]).replace(/[!'()*]/g, '');
        return encodeURIComponent(key) + '=' + encodeURIComponent(value);
    }).join('&');
    return query + '&w_rid=' + md5Hex(query + mixinKey);
}

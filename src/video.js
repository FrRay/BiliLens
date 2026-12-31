function initialState() {
    return (typeof unsafeWindow === 'undefined' ? window : unsafeWindow).__INITIAL_STATE__;
}

// 路由标识只取视频和分 P。追踪参数、播放时间和锚点不影响当前任务。
export function currentVideo() {
    const { pathname, searchParams } = new URL(location.href);
    const watchLater = pathname.startsWith('/list/watchlater/');
    let id = pathname.match(/^\/(?:video|list\/watchlater)\/(BV[\da-z]+|av\d+)(?:\/|$)/i)?.[1]
        || pathname.match(/^\/bangumi\/play\/(ep\d+|ss\d+)(?:\/|$)/i)?.[1];
    if (!id && watchLater) {
        const bv = searchParams.get('bvid');
        const aid = searchParams.get('aid');
        if (/^BV[\da-z]+$/i.test(bv)) id = bv;
        else if (/^\d+$/.test(aid)) id = 'av' + aid;
    }
    if (id?.startsWith('ss')) {
        const state = initialState();
        const ep = state?.epInfo || state?.episodeInfo;
        const season = ep?.season_id || state?.mediaInfo?.season_id;
        const episode = ep?.ep_id || ep?.id;
        if ('ss' + season === id && Number(episode) > 0) id = 'ep' + episode;
    }
    const p = Number(searchParams.get('p'));
    const part = Number.isSafeInteger(p) && p > 0 ? p : 1;
    // 无法确定是哪一集时，不把某集的总结保存为整季的历史。
    const key = id && !id.startsWith('ss') ? id + (part === 1 ? '' : '-p' + part) : null;
    return { id, part, key, route: key || pathname + location.search };
}

export function historyVideoUrl(key) {
    const match = /^(BV[\da-z]+|av\d+|ep\d+|ss\d+)(?:-p(\d+))?$/i.exec(key);
    if (!match) return null;
    const path = /^(BV|av)/i.test(match[1]) ? '/video/' : '/bangumi/play/';
    return path + match[1] + (match[2] ? '?p=' + match[2] : '');
}

function videoPart(data, part) {
    if (!data?.aid) return null;
    const pages = data.pages || [];
    const page = pages.find(item => Number(item?.page) === part);
    const cid = page?.cid || (part === 1 && !pages.length && data.cid);
    return cid ? { aid: data.aid, cid } : null;
}

function episodeInfo(ep, id) {
    if (!ep?.cid || !ep.aid || 'ep' + (ep.ep_id || ep.id) !== id) return null;
    return { aid: ep.aid, cid: ep.cid, ep_id: Number(id.slice(2)) };
}

async function requestData(path, signal) {
    const response = await fetch('https://api.bilibili.com' + path, { credentials: 'include', signal });
    if (!response.ok) throw new Error('视频信息请求失败 HTTP ' + response.status);
    return response.json();
}

export async function resolveVideo({ id, part }, signal) {
    // SPA 切换后初始数据可能仍指向上一条视频。仅复用身份匹配的记录。
    const state = initialState();
    if (!id) return null;
    if (id.startsWith('ep')) {
        const cached = episodeInfo(state?.epInfo || state?.episodeInfo, id);
        if (cached) return cached;
        const data = await requestData('/pgc/view/web/season?ep_id=' + id.slice(2), signal);
        const episodes = (data.result || data.data?.result)?.episodes || [];
        return episodeInfo(episodes.find(ep => 'ep' + ep.id === id), id);
    }
    // 季号不能唯一指向一集，交给当前播放器选择字幕。
    if (id.startsWith('ss')) return null;
    const video = state?.videoData;
    if (video && (video.bvid === id || 'av' + video.aid === id)) {
        const cached = videoPart(video, part);
        if (cached) return cached;
    }
    const query = /^av/i.test(id) ? 'aid=' + id.slice(2) : 'bvid=' + id;
    const { data } = await requestData('/x/web-interface/view?' + query, signal);
    return videoPart(data, part);
}

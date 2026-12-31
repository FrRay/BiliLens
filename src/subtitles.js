import { resolveVideo } from './video.js';
import { getWbiMixinKey, signWbiQuery } from './wbi.js';
import { fromPlayer } from './player-fallback.js';

function normalizeSubtitle(json) {
    if (!Array.isArray(json?.body)) return null;
    const body = json.body.flatMap(item => {
        const content = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!content) return [];
        const time = item.from == null ? NaN : Number(item.from);
        return [{ content, from: Number.isFinite(time) && time >= 0 ? time : null }];
    });
    return body.length ? { body } : null;
}

function pickTrack(tracks, preference) {
    const ai = item => /^ai(?:-|$)/i.test(item.lan) || /AI/i.test(item.lan_doc || '');
    if (preference === 'ai-zh' || preference === 'ai') {
        const chinese = preference === 'ai-zh' && tracks.find(item => item.lan === 'ai-zh');
        return chinese || tracks.find(ai) || tracks[0];
    }
    if (preference === 'original') return tracks.find(item => !ai(item)) || tracks[0];
    return tracks[0];
}

async function fromApi(video, preference, signal) {
    const [identity, key] = await Promise.all([
        resolveVideo(video, signal),
        getWbiMixinKey(signal),
    ]);
    if (!identity) throw new Error('未识别当前视频');
    const query = signWbiQuery({ ...identity, web_location: 1315873 }, key);
    const response = await fetch('https://api.bilibili.com/x/player/wbi/v2?' + query, {
        signal, credentials: 'include',
    });
    if (!response.ok) throw new Error('字幕接口 HTTP ' + response.status);
    const json = await response.json();
    const tracks = json.data?.subtitle?.subtitles?.filter(item => item?.subtitle_url);
    if (json.code !== 0 || !tracks?.length) throw new Error('未取得字幕地址');

    const track = pickTrack(tracks, preference);
    const file = await fetch(new URL(track.subtitle_url, location.href), { signal });
    if (!file.ok) throw new Error('字幕文件 HTTP ' + file.status);
    const subtitle = normalizeSubtitle(await file.json());
    if (!subtitle) throw new Error('字幕文件为空');
    return subtitle;
}

export async function loadSubtitles(video, preference, signal) {
    const direct = new AbortController();
    const cancel = () => direct.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, 12000);
    try {
        return await fromApi(video, preference, direct.signal);
    } catch (error) {
        direct.abort();
        if (signal.aborted) throw error;
        console.debug('[BiliLens] 改用播放器读取字幕', error.message);
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
    }
    return fromPlayer(tracks => pickTrack(tracks, preference), normalizeSubtitle, signal);
}

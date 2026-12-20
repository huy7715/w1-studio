// Auto-create & bind YouTube Live broadcasts using the shared YouTube OAuth setup.
const fs = require('node:fs');
const path = require('node:path');
const { cfg } = require('./lib.cjs');
const { pinned } = require('./storage-paths.cjs');
const { youtubeStatus, request, readClient, accessToken, api, uploadApi } = require('./youtube-upload.cjs');

const livestreamDir = path.join(cfg.root, 'livestream');
const thumbnailsDir = path.join(livestreamDir, '01-thumbnails');
const cheatSheetFile = path.join(thumbnailsDir, 'live-titles-cheat-sheet.txt');
const lastLiveFile = path.join(livestreamDir, 'last-live.json');

const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const THUMB_ERROR = 'YouTube chỉ hỗ trợ ảnh bìa JPG hoặc PNG tối đa 2 MB.';
const MIME_BY_EXT = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

const DEFAULT_GAMES = {
  valorant: {
    id: 'valorant',
    label: 'VALORANT',
    thumbnail: 'live-valorant.jpg',
    defaultTitle: '🔴 LIVE | VALORANT: Tryhard Leo Rank — Top Frag Hay Đáy Xã Hội? | W1 Play',
    description: [
      '🔴 Livestream VALORANT cùng W1 Play — tryhard leo rank, gánh team và giao lưu cùng anh em!',
      '',
      '💬 Anh em ghé xem nhớ bấm Like & Đăng ký kênh để không bỏ lỡ các buổi live và highlight Shorts mỗi ngày nhé!',
      '',
      '#valorant #valorantvn #livestream #w1play #gaming',
    ].join('\n'),
    tags: ['valorant', 'valorant vietnam', 'valorant live', 'valorant rank', 'w1 play', 'livestream game'],
  },
  tft: {
    id: 'tft',
    label: 'TFT Mùa 19',
    thumbnail: 'live-tft.jpg',
    defaultTitle: '🔴 LIVE | TFT Mùa 19: Leo Bạch Kim Bằng Bài Dị Tạo Tác — Top 1 Hay Top 8? | W1 Play',
    description: [
      '🔴 Livestream Đấu Trường Chân Lý (TFT Mùa 19) cùng W1 Play — test bài dị, săn lõi kim cương và leo rank cùng anh em!',
      '',
      '💬 Ghé xem nhớ để lại 1 Like & Subscribe ủng hộ kênh nhé!',
      '',
      '#tft #dtcl #tftmua19 #livestream #w1play',
    ].join('\n'),
    tags: ['tft', 'dtcl', 'tft mua 19', 'dau truong chan ly', 'tft live', 'w1 play'],
  },
  aram: {
    id: 'aram',
    label: 'ARAM Hỗn Loạn',
    thumbnail: 'live-aram.jpg',
    defaultTitle: '🔴 LIVE | ARAM Hỗn Loạn: Săn Combo 3 Lõi Kim Cương Lỗi Nhất Game! | W1 Play',
    description: [
      '🔴 Livestream Liên Minh Huyền Thoại — ARAM Hỗn Loạn cùng W1 Play! Build dị, săn lõi kim cương và quẩy tưng bừng cùng anh em.',
      '',
      '💬 Ghé xem nhớ bấm Like & Đăng ký kênh để tụi mình có thêm động lực lên sóng mỗi tối nhé!',
      '',
      '#lmht #aram #lol #livestream #w1play',
    ].join('\n'),
    tags: ['lmht', 'lien minh huyen thoai', 'aram', 'aram hon loan', 'lol live', 'w1 play'],
  },
  custom: {
    id: 'custom',
    label: 'Custom / Game khác',
    thumbnail: '',
    defaultTitle: '🔴 LIVE | Quẩy Game & Giao Lưu Buổi Tối Cùng Anh Em | W1 Play',
    description: [
      '🔴 Livestream giao lưu cùng W1 Play!',
      '',
      '💬 Anh em ghé xem nhớ bấm Like & Đăng ký kênh nhé!',
      '',
      '#livestream #gaming #w1play',
    ].join('\n'),
    tags: ['w1 play', 'livestream', 'gaming vietnam'],
  },
};

function isFile(file) {
  try { return !!fs.statSync(pinned(file), { throwIfNoEntry: false })?.isFile(); } catch { return false; }
}

function readTextSafe(file) {
  return fs.readFileSync(pinned(file), 'utf8').replace(/^\uFEFF/, '');
}

function parseCheatSheet() {
  const titles = { tft: [], aram: [], valorant: [], custom: [] };
  if (!isFile(cheatSheetFile)) return titles;
  let section = null;
  for (const rawLine of readTextSafe(cheatSheetFile).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^1\.\s*LIVE\s*TFT/i.test(line)) { section = 'tft'; continue; }
    if (/^2\.\s*LIVE\s*ARAM/i.test(line)) { section = 'aram'; continue; }
    if (/^3\.\s*LIVE\s*VALORANT/i.test(line)) { section = 'valorant'; continue; }
    if (section && line.startsWith('- ')) {
      const title = line.slice(2).trim();
      if (title) titles[section].push(title);
    }
  }
  return titles;
}

function listThumbnails() {
  if (!fs.existsSync(thumbnailsDir)) return [];
  const entries = fs.readdirSync(thumbnailsDir, { withFileTypes: true });
  return entries
    .filter(e => e.isFile() && MIME_BY_EXT[path.extname(e.name).toLowerCase()])
    .map(e => {
      const fullPath = path.join(thumbnailsDir, e.name);
      const stat = fs.statSync(fullPath);
      return { name: e.name, path: fullPath, sizeBytes: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
    })
    .filter(t => t.sizeBytes <= MAX_THUMB_BYTES)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function readLastLive() {
  if (!isFile(lastLiveFile)) return null;
  try { return JSON.parse(readTextSafe(lastLiveFile)); } catch { return null; }
}

function getLiveInfo() {
  const parsed = parseCheatSheet();
  const presets = Object.values(DEFAULT_GAMES).map(g => ({
    ...g,
    titles: parsed[g.id]?.length ? parsed[g.id] : [g.defaultTitle],
  }));
  return {
    livestreamDir,
    thumbnailsDir,
    cheatSheetFile,
    youtube: youtubeStatus(),
    presets,
    thumbnails: listThumbnails(),
    lastLive: readLastLive(),
  };
}

function clampTitle(raw) {
  const clean = String(raw || '').trim();
  if (!clean) throw new Error('Tiêu đề livestream không được để trống.');
  return clean.slice(0, 100).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
}

function normalizeTags(rawTags) {
  const list = Array.isArray(rawTags) ? rawTags : String(rawTags || '').split(/[,\n]/);
  const tags = [];
  let length = 0;
  for (const raw of list) {
    const tag = String(raw || '').trim();
    const cost = tag.length + (tags.length ? 1 : 0) + (tag.includes(' ') ? 2 : 0);
    if (!tag || length + cost > 450) continue;
    tags.push(tag);
    length += cost;
  }
  return tags;
}

function resolveThumbnail(thumbnail) {
  if (!thumbnail) return null;
  const base = path.basename(String(thumbnail).trim());
  if (!base || base === '.' || base === '..') return null;
  const candidate = path.join(thumbnailsDir, base);
  const ext = path.extname(candidate).toLowerCase();
  if (!MIME_BY_EXT[ext]) throw new Error(THUMB_ERROR);
  if (!isFile(candidate)) throw new Error('Không tìm thấy ảnh bìa: ' + candidate);
  if (fs.statSync(pinned(candidate)).size > MAX_THUMB_BYTES) throw new Error(THUMB_ERROR);
  return { file: candidate, name: base, mime: MIME_BY_EXT[ext] };
}

function liveOptions(input = {}) {
  const game = DEFAULT_GAMES[input.game] ? input.game : 'valorant';
  const preset = DEFAULT_GAMES[game];
  const parsed = parseCheatSheet();
  const fallbackTitle = parsed[game]?.[0] || preset.defaultTitle;

  const title = clampTitle(input.title || fallbackTitle);
  const description = String(input.description ?? preset.description).trim();
  const tags = normalizeTags(input.tags ?? preset.tags);
  const privacy = input.privacy || 'public';
  if (!['public', 'unlisted', 'private'].includes(privacy)) {
    throw new Error('Privacy phải là public, unlisted hoặc private.');
  }
  const latency = input.latency || 'ultraLow';
  if (!['ultraLow', 'low', 'normal'].includes(latency)) {
    throw new Error('Latency phải là ultraLow, low hoặc normal.');
  }
  let scheduledStartTime = input.scheduledStartTime || new Date().toISOString();
  if (!Number.isFinite(Date.parse(scheduledStartTime))) {
    throw new Error('scheduledStartTime không hợp lệ (cần định dạng ISO 8601).');
  }
  scheduledStartTime = new Date(Date.parse(scheduledStartTime)).toISOString();

  const autoStart = input.autoStart !== undefined ? Boolean(input.autoStart) : true;
  const autoStop = input.autoStop !== undefined ? Boolean(input.autoStop) : true;
  const noThumbnail = Boolean(input.noThumbnail);
  const thumbName = noThumbnail ? '' : (input.thumbnail !== undefined ? input.thumbnail : preset.thumbnail);
  const thumbnail = thumbName ? resolveThumbnail(thumbName) : null;
  const streamId = input.streamId ? String(input.streamId).trim() : '';

  return { game, title, description, tags, privacy, latency, scheduledStartTime, autoStart, autoStop, thumbnail, streamId };
}

async function listStreams() {
  const client = readClient();
  const Authorization = 'Bearer ' + await accessToken(client);
  const { data } = await request(
    'GET',
    api + '/youtube/v3/liveStreams?part=id,snippet,cdn,status&mine=true&maxResults=25',
    { Authorization }
  );
  const items = (data.items || []).map(s => ({
    id: s.id,
    title: s.snippet?.title || 'Untitled stream',
    isDefaultStream: Boolean(s.snippet?.isDefaultStream),
    isReusable: Boolean(s.cdn?.isReusable ?? true),
    ingestionType: s.cdn?.ingestionType || 'rtmp',
    resolution: s.cdn?.resolution || 'variable',
    frameRate: s.cdn?.frameRate || 'variable',
    streamStatus: s.status?.streamStatus || 'unknown',
  }));
  // Prefer default / reusable stream first
  items.sort((a, b) => Number(b.isDefaultStream) - Number(a.isDefaultStream) || Number(b.isReusable) - Number(a.isReusable));
  return items;
}

async function createBroadcast(rawOptions = {}, { dryRun = false } = {}) {
  const opts = liveOptions(rawOptions);
  const broadcastPayload = {
    snippet: {
      title: opts.title,
      description: opts.description,
      scheduledStartTime: opts.scheduledStartTime,
    },
    status: {
      privacyStatus: opts.privacy,
      selfDeclaredMadeForKids: false,
    },
    contentDetails: {
      enableAutoStart: opts.autoStart,
      enableAutoStop: opts.autoStop,
      latencyPreference: opts.latency,
      monitorStream: { enableMonitorStream: false },
    },
  };

  if (dryRun) {
    return { dryRun: true, options: opts, broadcastPayload };
  }

  const client = readClient();
  const Authorization = 'Bearer ' + await accessToken(client);
  const warnings = [];

  // 1. Create the live broadcast
  const { data: broadcast } = await request(
    'POST',
    api + '/youtube/v3/liveBroadcasts?part=snippet,status,contentDetails',
    { Authorization, 'Content-Type': 'application/json; charset=UTF-8' },
    JSON.stringify(broadcastPayload)
  );
  if (!broadcast?.id) throw new Error('YouTube không trả về broadcast ID.');
  const id = broadcast.id;

  // 2. Apply Gaming category (20), Vietnamese language, and tags via videos.update
  try {
    await request(
      'PUT',
      api + '/youtube/v3/videos?part=snippet',
      { Authorization, 'Content-Type': 'application/json; charset=UTF-8' },
      JSON.stringify({
        id,
        snippet: {
          title: opts.title,
          description: opts.description,
          tags: opts.tags,
          categoryId: '20',
          defaultLanguage: 'vi',
          defaultAudioLanguage: 'vi',
        },
      })
    );
  } catch (err) {
    warnings.push('Không cập nhật được category/tags: ' + err.message);
  }

  // 3. Upload thumbnail if selected
  let thumbnailUploaded = false;
  if (opts.thumbnail) {
    try {
      const size = fs.statSync(pinned(opts.thumbnail.file)).size;
      await request(
        'POST',
        uploadApi + '/thumbnails/set?videoId=' + encodeURIComponent(id) + '&uploadType=media',
        { Authorization, 'Content-Type': opts.thumbnail.mime, 'Content-Length': size },
        fs.createReadStream(pinned(opts.thumbnail.file))
      );
      thumbnailUploaded = true;
    } catch (err) {
      warnings.push('Tạo phiên live thành công nhưng upload ảnh bìa bị lỗi: ' + err.message);
    }
  }

  // 4. Bind to existing OBS persistent stream key
  let boundStream = null;
  try {
    const streams = await listStreams();
    const targetStreamId = opts.streamId || streams[0]?.id;
    if (targetStreamId) {
      await request(
        'POST',
        api + '/youtube/v3/liveBroadcasts/bind?id=' + encodeURIComponent(id) +
          '&part=id,contentDetails&streamId=' + encodeURIComponent(targetStreamId),
        { Authorization }
      );
      boundStream = streams.find(s => s.id === targetStreamId) || { id: targetStreamId, title: targetStreamId };
    } else {
      warnings.push('Chưa tìm thấy Stream Key sẵn trên kênh — hãy mở YouTube Studio Live Control Room để gắn Stream Key của OBS.');
    }
  } catch (err) {
    warnings.push('Không gắn được Stream Key OBS tự động: ' + err.message);
  }

  const result = {
    ok: true,
    id,
    game: opts.game,
    title: opts.title,
    privacy: opts.privacy,
    autoStart: opts.autoStart,
    autoStop: opts.autoStop,
    latency: opts.latency,
    thumbnail: opts.thumbnail?.name || null,
    thumbnailUploaded,
    boundStream,
    watchUrl: 'https://youtube.com/live/' + id,
    studioUrl: 'https://studio.youtube.com/video/' + id + '/livestreaming',
    createdAt: new Date().toISOString(),
    warnings,
  };

  try {
    fs.mkdirSync(livestreamDir, { recursive: true });
    fs.writeFileSync(pinned(lastLiveFile), JSON.stringify(result, null, 2), 'utf8');
  } catch {}

  return result;
}

async function bindBroadcastToStream(broadcastId, streamId = '') {
  const id = String(broadcastId || '').trim();
  if (!id) throw new Error('Thiếu broadcastId để gắn OBS Stream Key.');
  const client = readClient();
  const Authorization = 'Bearer ' + await accessToken(client);
  const streams = await listStreams();
  let boundStream = null;
  let targetStreamId = String(streamId || '').trim();
  if (!targetStreamId) {
    boundStream = streams[0] || null;
    targetStreamId = boundStream?.id || '';
  } else {
    boundStream = streams.find(s => s.id === targetStreamId) || { id: targetStreamId, title: targetStreamId };
  }
  if (!targetStreamId) {
    throw new Error('Không tìm thấy Stream Key nào trên kênh YouTube. Hãy mở YouTube Studio Go Live ít nhất 1 lần để tạo key mặc định.');
  }
  await request(
    'POST',
    api + '/youtube/v3/liveBroadcasts/bind?id=' + encodeURIComponent(id) +
      '&part=id,contentDetails&streamId=' + encodeURIComponent(targetStreamId),
    { Authorization }
  );
  const last = readLastLive();
  if (last && last.id === id) {
    last.boundStream = boundStream;
    last.warnings = (last.warnings || []).filter(w => !/Stream Key/i.test(w));
    try { fs.writeFileSync(pinned(lastLiveFile), JSON.stringify(last, null, 2), 'utf8'); } catch {}
  }
  return { ok: true, id, boundStream };
}

const broadcastsUrl = api + '/youtube/v3/liveBroadcasts?part=id,snippet,status,contentDetails';

function broadcastInfo(item, status) {
  return {
    id: item.id,
    title: item.snippet?.title || 'Untitled',
    lifeCycleStatus: item.status?.lifeCycleStatus || status,
    privacyStatus: item.status?.privacyStatus ?? null,
    scheduledStartTime: item.snippet?.scheduledStartTime || null,
    enableAutoStart: item.contentDetails?.enableAutoStart ?? null,
    enableAutoStop: item.contentDetails?.enableAutoStop ?? null,
    boundStreamId: item.contentDetails?.boundStreamId || null,
    watchUrl: 'https://youtube.com/live/' + item.id,
    studioUrl: 'https://studio.youtube.com/video/' + item.id + '/livestreaming',
  };
}

async function listActiveOrUpcomingBroadcasts() {
  const client = readClient();
  const Authorization = 'Bearer ' + await accessToken(client);
  const results = [];
  for (const status of ['active', 'upcoming']) {
    const url = broadcastsUrl + '&broadcastStatus=' + status + '&maxResults=50';
    const rooms = [];
    let pageToken = '';
    do {
      const { data } = await request('GET', url + pageToken, { Authorization });
      for (const item of data.items || []) rooms.push(broadcastInfo(item, status));
      pageToken = data.nextPageToken ? '&pageToken=' + encodeURIComponent(data.nextPageToken) : '';
    } while (pageToken);
    if (status === 'upcoming') {
      rooms.sort((a, b) => Number(b.lifeCycleStatus === 'ready') - Number(a.lifeCycleStatus === 'ready'));
    }
    results.push(...rooms);
  }
  return results;
}

async function updateActiveBroadcast(rawOptions = {}) {
  const open = await listActiveOrUpcomingBroadcasts();
  const broadcastId = String(rawOptions.broadcastId || '').trim();
  if (!broadcastId && open.length > 1) {
    throw new Error('Có nhiều phòng Live đang mở hoặc đã lên lịch. Hãy chọn đúng phòng cần đồng bộ trong danh sách thả xuống rồi thử lại.');
  }
  let target = broadcastId ? open.find(b => b.id === broadcastId) : open[0];
  if (!target && !broadcastId) {
    throw new Error('Chưa thấy phòng Live nào đang mở/chờ trên YouTube Studio. Hãy mở YouTube Go Live (Dual-Format) trước rồi bấm lại nút này!');
  }
  const client = readClient();
  const Authorization = 'Bearer ' + await accessToken(client);
  if (!target) {
    const { data } = await request('GET', broadcastsUrl + '&id=' + encodeURIComponent(broadcastId), { Authorization });
    const item = data.items?.find(b => b.id === broadcastId);
    if (!item || ['complete', 'revoked'].includes(item.status?.lifeCycleStatus)) {
      throw new Error('Không tìm thấy phòng Live đã chọn đang mở hoặc chờ. Hãy quét phòng và chọn lại.');
    }
    target = broadcastInfo(item);
  }

  const targetId = target.id;
  const opts = liveOptions(rawOptions);
  const warnings = [];
  // Update title, description, tags, category (20=Gaming), Vietnamese language WITHOUT touching Dual-Format stream binding
  await request(
    'PUT',
    api + '/youtube/v3/videos?part=snippet',
    { Authorization, 'Content-Type': 'application/json; charset=UTF-8' },
    JSON.stringify({
      id: targetId,
      snippet: {
        title: opts.title,
        description: opts.description,
        tags: opts.tags,
        categoryId: '20',
        defaultLanguage: 'vi',
        defaultAudioLanguage: 'vi',
      },
    })
  );

  // Upload thumbnail if selected
  let thumbnailUploaded = false;
  if (opts.thumbnail) {
    try {
      const size = fs.statSync(pinned(opts.thumbnail.file)).size;
      await request(
        'POST',
        uploadApi + '/thumbnails/set?videoId=' + encodeURIComponent(targetId) + '&uploadType=media',
        { Authorization, 'Content-Type': opts.thumbnail.mime, 'Content-Length': size },
        fs.createReadStream(pinned(opts.thumbnail.file))
      );
      thumbnailUploaded = true;
    } catch (err) {
      warnings.push('Đã cập nhật tiêu đề/mô tả nhưng upload ảnh bìa bị lỗi: ' + err.message);
    }
  }

  const result = {
    ok: true,
    id: targetId,
    mode: 'dual-format-sync',
    game: opts.game,
    title: opts.title,
    privacy: target.privacyStatus,
    autoStart: target.enableAutoStart,
    autoStop: target.enableAutoStop,
    thumbnail: opts.thumbnail?.name || null,
    thumbnailUploaded,
    boundStream: target.boundStreamId ? { id: target.boundStreamId, title: 'Dual-Format / OBS Stream' } : null,
    watchUrl: target.watchUrl,
    studioUrl: target.studioUrl,
    createdAt: new Date().toISOString(),
    warnings,
  };

  try {
    fs.mkdirSync(livestreamDir, { recursive: true });
    fs.writeFileSync(pinned(lastLiveFile), JSON.stringify(result, null, 2), 'utf8');
  } catch {}

  return result;
}

function getCheatSheetText() {
  return isFile(cheatSheetFile) ? readTextSafe(cheatSheetFile) : '';
}

function saveCheatSheetText(text) {
  if (typeof text !== 'string' || text.length > 50000) throw new Error('Nội dung cheat-sheet không hợp lệ.');
  fs.mkdirSync(thumbnailsDir, { recursive: true });
  fs.writeFileSync(pinned(cheatSheetFile), text.replace(/\r\n/g, '\n'), 'utf8');
  return { ok: true };
}

function saveUploadedThumbnail(filename, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('File ảnh bìa trống.');
  const rawBase = path.basename(String(filename || 'live-custom.jpg').trim());
  const ext = path.extname(rawBase).toLowerCase();
  const signature = ext === '.png' ? '89504e470d0a1a0a' : 'ffd8ff';
  if (buffer.length > MAX_THUMB_BYTES || !MIME_BY_EXT[ext] ||
      buffer.toString('hex', 0, signature.length / 2) !== signature) throw new Error(THUMB_ERROR);
  const stem = rawBase.slice(0, -ext.length).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'live-thumb';
  const safeName = stem + ext;
  fs.mkdirSync(thumbnailsDir, { recursive: true });
  const target = pinned(path.join(thumbnailsDir, safeName));
  fs.writeFileSync(target, buffer);
  return { ok: true, name: safeName, path: target, sizeBytes: buffer.length };
}

async function main(argv) {
  const args = [...argv];
  if (args.includes('--status')) {
    console.log(JSON.stringify(getLiveInfo(), null, 2));
    return;
  }
  if (args.includes('--streams')) {
    console.log(JSON.stringify(await listStreams(), null, 2));
    return;
  }
  const opts = {};
  let dryRun = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === '--create') continue;
    else if (flag === '--dry-run') dryRun = true;
    else if (flag === '--no-thumbnail') opts.noThumbnail = true;
    else if (flag === '--no-auto-start') opts.autoStart = false;
    else if (flag === '--no-auto-stop') opts.autoStop = false;
    else if (flag === '--game' && args.length) opts.game = args.shift().toLowerCase();
    else if (flag === '--title' && args.length) opts.title = args.shift();
    else if (flag === '--description' && args.length) opts.description = args.shift();
    else if (flag === '--privacy' && args.length) opts.privacy = args.shift();
    else if (flag === '--latency' && args.length) opts.latency = args.shift();
    else if (flag === '--thumbnail' && args.length) opts.thumbnail = args.shift();
    else if (flag === '--stream-id' && args.length) opts.streamId = args.shift();
    else if (!flag.startsWith('-') && !opts.game) opts.game = flag.toLowerCase();
    else throw new Error('Unknown or incomplete option: ' + flag);
  }
  const res = await createBroadcast(opts, { dryRun });
  if (dryRun) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log('Livestream created: ' + res.title);
  console.log('Watch:  ' + res.watchUrl);
  console.log('Studio: ' + res.studioUrl);
  if (res.boundStream) console.log('OBS Stream bound: ' + res.boundStream.title + ' (' + res.boundStream.id + ')');
  if (res.thumbnailUploaded) console.log('Thumbnail uploaded: ' + res.thumbnail);
  for (const w of res.warnings) console.warn('Warning: ' + w);
}

module.exports = {
  livestreamDir, thumbnailsDir, MAX_THUMB_BYTES, THUMB_ERROR, getLiveInfo, liveOptions, listStreams,
  listActiveOrUpcomingBroadcasts, updateActiveBroadcast, createBroadcast,
  bindBroadcastToStream, getCheatSheetText, saveCheatSheetText, saveUploadedThumbnail,
};

if (require.main === module) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

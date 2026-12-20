// Upload the last exported video. Status and dry-run never write to the data folder.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { cfg } = require('./lib.cjs');
const { checkedProject, pinned } = require('./storage-paths.cjs');
const { readEdit } = require('./project-edit.cjs');

const oauthDir = path.join(cfg.root, 'tools', 'youtube-oauth');
const clientFile = path.join(oauthDir, 'client_secret.json');
const tokenFile = path.join(oauthDir, 'token.json');
const api = 'https://www.googleapis.com';
const uploadApi = api + '/upload/youtube/v3';
const isFile = file => !!fs.statSync(pinned(file), { throwIfNoEntry: false })?.isFile();
const readText = file => fs.readFileSync(pinned(file), 'utf8').replace(/^\uFEFF/, '');

function youtubeStatus() {
  const hasClientSecret = isFile(clientFile);
  const hasToken = isFile(tokenFile);
  let hasLiveScope = false;
  if (hasToken) {
    try {
      const token = JSON.parse(readText(tokenFile));
      const scopes = String(token?.scope || '').split(/\s+/);
      hasLiveScope = scopes.includes(api + '/auth/youtube') || scopes.includes(api + '/auth/youtube.force-ssl');
    } catch {}
  }
  return { hasClientSecret, hasToken, hasLiveScope, oauthDir };
}

function uploadOptions({ privacy = 'private', publishAt, noThumbnail = false }) {
  if (!['private', 'unlisted', 'public'].includes(privacy)) throw new Error('Choose private, unlisted or public.');
  if (publishAt != null && (typeof publishAt !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(publishAt) ||
      !Number.isFinite(Date.parse(publishAt)))) {
    throw new Error('Use an ISO 8601 publish time with a time zone, e.g. 2030-01-01T12:00:00Z.');
  }
  if (typeof noThumbnail !== 'boolean') throw new Error('noThumbnail must be a boolean.');
  return { privacy, publishAt, noThumbnail };
}

function readMetadata(file) {
  const text = readText(file).replace(/\r\n/g, '\n').trim();
  const sections = text.match(/^TITLE\n([\s\S]*?)^DESCRIPTION\n([\s\S]*?)^TAGS(?:\n([\s\S]*))?$/m);
  if (!sections) throw new Error('Expected TITLE, DESCRIPTION and TAGS sections in ' + file);
  return { title: sections[1], description: sections[2], tags: (sections[3] || '').split(/[,\n]/) };
}

function prepareUpload(name, { privacy, publishAt, noThumbnail }) {
  const project = checkedProject(name);
  const dir = path.join(cfg.output, name);
  const video = pinned(path.join(dir, name + '.mp4'));
  const stat = fs.statSync(video, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error('Make the final video first. Missing or empty file: ' + video);
  const txt = path.join(dir, 'youtube.txt');
  const metadata = isFile(txt) ? txt : project.editPath;
  const yt = metadata === txt ? readMetadata(txt) : readEdit(metadata).edit.youtube;
  const title = String(yt?.title || '').trim().slice(0, 100).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  if (!title) throw new Error('Missing YouTube title in ' + metadata);
  const tags = [];
  let length = 0;
  for (const raw of yt.tags || []) {
    const tag = raw.trim();
    // YouTube counts separators and quotes around multi-word tags.
    const cost = tag.length + (tags.length ? 1 : 0) + (tag.includes(' ') ? 2 : 0);
    if (!tag || length + cost > 450) continue;
    tags.push(tag);
    length += cost;
  }
  const payload = {
    snippet: { title, description: (yt.description || '').trim(), tags, categoryId: '20',
      defaultLanguage: 'vi', defaultAudioLanguage: 'vi' },
    status: { privacyStatus: publishAt ? 'private' : privacy, selfDeclaredMadeForKids: false,
      ...(publishAt ? { publishAt } : {}) },
  };
  const cover = path.join(dir, name + ' - cover.jpg');
  let thumbnail = null;
  try {
    if (!noThumbnail && isFile(cover)) thumbnail = cover;
  } catch (err) { console.warn('Skipping thumbnail: ' + err.message); }
  return { video, sizeBytes: stat.size, thumbnail, metadata, payload };
}

function prepareDailyNewsUpload(slug, { privacy, publishAt, noThumbnail }) {
  if (!slug || /[\\/]/.test(slug) || slug === '.' || slug === '..') throw new Error('Invalid Daily News slug.');
  const newsFile = pinned(path.join(cfg.root, 'daily-news', slug, 'news.json'));
  if (!isFile(newsFile)) throw new Error('Daily News project not found: ' + newsFile);
  const news = JSON.parse(readText(newsFile));
  const outSlug = news.slug || slug;
  const dir = path.join(cfg.output, outSlug);
  const video = pinned(path.join(dir, 'final.mp4'));
  const stat = fs.statSync(video, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error('Render the Daily News Short first. Missing: ' + video);
  const title = String(news.youtubeTitle || slug).trim().slice(0, 100).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  const hashtags = String(news.hashtags || '').trim();
  const rawDesc = String(news.youtubeDescription || '').trim();
  const descParts = hashtags && !rawDesc.includes(hashtags) ? [rawDesc, hashtags].filter(Boolean) : [rawDesc].filter(Boolean);
  const description = descParts.join('\n\n');
  const rawTags = hashtags.split(/[\s,]+/).map(s => s.replace(/^#/, '').trim()).filter(Boolean);
  const tags = [];
  let length = 0;
  for (const tag of rawTags) {
    const cost = tag.length + (tags.length ? 1 : 0) + (tag.includes(' ') ? 2 : 0);
    if (!tag || length + cost > 450) continue;
    tags.push(tag);
    length += cost;
  }
  const payload = {
    snippet: { title, description, tags, categoryId: '20', defaultLanguage: 'vi', defaultAudioLanguage: 'vi' },
    status: {
      privacyStatus: publishAt ? 'private' : privacy,
      selfDeclaredMadeForKids: false,
      ...(publishAt ? { publishAt } : {}),
    },
  };
  const cover = path.join(dir, 'cover.jpg');
  let thumbnail = null;
  try {
    if (!noThumbnail && isFile(cover)) thumbnail = cover;
  } catch (err) { console.warn('Skipping thumbnail: ' + err.message); }
  return { video, sizeBytes: stat.size, thumbnail, metadata: newsFile, payload };
}

// Only buffer the small API response. Pipe media with backpressure.
function request(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    if (typeof body === 'string') headers['Content-Length'] = Buffer.byteLength(body);
    const req = https.request(url, { method, headers }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        let data;
        try { data = JSON.parse(text); } catch { data = {}; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const reason = data.error?.message || data.error_description || res.statusMessage;
          return reject(new Error('Google API ' + res.statusCode + ': ' + reason));
        }
        resolve({ data, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('Google API request timed out.')));
    if (body?.pipe) {
      req.on('close', () => body.destroy());
      body.on('error', err => req.destroy(err));
      body.pipe(req);
    } else req.end(body);
  });
}

function readClient() {
  if (!isFile(clientFile)) throw new Error([
    'YouTube OAuth setup required. Missing client_secret.json.',
    '1. Enable YouTube Data API v3 in Google Cloud and configure the OAuth consent screen.',
    '2. Create a Desktop app OAuth client and save its downloaded JSON as ' + clientFile,
    '3. Run .\\yt.ps1 upload -Auth and allow access to your YouTube channel.',
  ].join('\n'));
  let client;
  try { client = JSON.parse(readText(clientFile)).installed; } catch {}
  if (!client?.client_id || !client.client_secret) throw new Error('Expected Desktop app OAuth JSON in ' + clientFile);
  return { client_id: client.client_id, client_secret: client.client_secret };
}

async function exchange(client, grant) {
  const { data } = await request('POST', 'https://oauth2.googleapis.com/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ ...client, ...grant }).toString());
  const refresh_token = data.refresh_token || grant.refresh_token;
  if (!data.access_token || !refresh_token || !data.expires_in) throw new Error('Missing OAuth tokens. Run --auth again.');
  const prev = isFile(tokenFile) ? (() => { try { return JSON.parse(readText(tokenFile)); } catch { return {}; } })() : {};
  const token = {
    access_token: data.access_token,
    refresh_token,
    scope: data.scope || prev.scope || '',
    expiry_date: Date.now() + data.expires_in * 1000,
  };
  const temp = pinned(tokenFile + '.' + crypto.randomUUID() + '.tmp');
  fs.writeFileSync(temp, JSON.stringify(token, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, pinned(tokenFile));
  return token.access_token;
}

function accessToken(client) {
  if (!isFile(tokenFile)) throw new Error('Connect YouTube first: .\\yt.ps1 upload -Auth');
  let token;
  try { token = JSON.parse(readText(tokenFile)); } catch {}
  if (token?.access_token && token.expiry_date > Date.now() + 60000) return token.access_token;
  if (!token?.refresh_token) throw new Error('Reconnect YouTube: .\\yt.ps1 upload -Auth');
  console.log('Refreshing YouTube access…');
  return exchange(client, { grant_type: 'refresh_token', refresh_token: token.refresh_token });
}

function authorize(client) {
  const state = crypto.randomBytes(32).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  let server, timer;
  return new Promise((resolve, reject) => {
    let redirect;
    server = http.createServer((req, res) => {
      let url;
      try { url = new URL(req.url, redirect); } catch { return res.writeHead(400).end(); }
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' || url.pathname !== '/' || url.searchParams.get('state') !== state) {
        return res.writeHead(400).end('Invalid OAuth callback.');
      }
      const code = url.searchParams.get('code');
      res.end('You can close this tab and return to W1 Studio to check the connection.');
      if (!code) return reject(new Error('YouTube authorization was denied or cancelled.'));
      resolve({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    });
    timer = setTimeout(() => reject(new Error('YouTube authorization timed out.')), 300000);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      redirect = 'http://127.0.0.1:' + server.address().port + '/';
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: client.client_id, redirect_uri: redirect, response_type: 'code', state,
        scope: api + '/auth/youtube.upload ' + api + '/auth/youtube.readonly ' + api + '/auth/youtube',
        access_type: 'offline', prompt: 'consent', code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      });
      console.log('Approve YouTube access in your browser within five minutes.');
      const [cmd, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
        : [process.platform === 'darwin' ? 'open' : 'xdg-open'];
      execFile(cmd, [...args, url], { windowsHide: true }, err => {
        if (err) reject(new Error('Unable to open the default browser for YouTube authorization.'));
      });
    });
  }).finally(() => {
    clearTimeout(timer);
    server.close();
  });
}

async function connect(client) {
  const token = await exchange(client, await authorize(client));
  console.log('YouTube connected.');
  try {
    const { data } = await request('GET', api + '/youtube/v3/channels?part=snippet&mine=true',
      { Authorization: 'Bearer ' + token });
    const channel = data.items?.[0];
    if (channel) console.log('Channel: ' + channel.snippet.title + ' (' + channel.id + ')');
  } catch (err) { console.warn('Could not read channel details: ' + err.message); }
}

async function upload(client, { video, sizeBytes, thumbnail, payload }) {
  const Authorization = 'Bearer ' + await accessToken(client);
  console.log('Uploading ' + path.basename(video) + ' (' + payload.status.privacyStatus + ')');
  const { headers } = await request('POST', uploadApi + '/videos?uploadType=resumable&part=snippet,status', {
    Authorization, 'Content-Type': 'application/json; charset=UTF-8',
    'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': sizeBytes,
  }, JSON.stringify(payload));
  const session = new URL(headers.location);
  if (session.protocol !== 'https:' || !session.hostname.endsWith('.googleapis.com')) throw new Error('Invalid upload session.');
  const stream = fs.createReadStream(video);
  let last = -1;
  stream.on('data', () => {
    const percent = Math.floor(stream.bytesRead * 100 / sizeBytes);
    if (percent > last) {
      last = percent;
      console.log('Upload ' + percent + '%');
    }
  });
  const { data } = await request('PUT', session, {
    Authorization, 'Content-Type': 'video/mp4', 'Content-Length': sizeBytes,
  }, stream);
  if (!data.id) throw new Error('YouTube returned no video ID. Check YouTube Studio before retrying.');
  console.log('https://youtu.be/' + data.id);
  console.log('https://studio.youtube.com/video/' + data.id + '/edit');
  let thumbnailUploaded = false;
  let thumbnailWarning = null;
  if (thumbnail) {
    try {
      await request('POST', uploadApi + '/thumbnails/set?videoId=' + encodeURIComponent(data.id) + '&uploadType=media',
        { Authorization, 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(thumbnail).size },
        fs.createReadStream(pinned(thumbnail)));
      thumbnailUploaded = true;
      console.log('Thumbnail uploaded.');
    } catch (err) {
      thumbnailWarning = err.message;
      console.warn('Warning: video uploaded, but thumbnail failed: ' + err.message);
    }
  }
  try {
    const record = {
      id: data.id,
      url: 'https://youtu.be/' + data.id,
      studioUrl: 'https://studio.youtube.com/video/' + data.id + '/edit',
      title: payload.snippet.title,
      privacy: payload.status.privacyStatus,
      publishAt: payload.status.publishAt || null,
      thumbnailUploaded,
      thumbnailWarning,
      uploadedAt: new Date().toISOString(),
    };
    fs.writeFileSync(pinned(path.join(path.dirname(video), 'published.json')), JSON.stringify(record, null, 2), 'utf8');
  } catch {}
}

async function main([name, ...args]) {
  if (!args.length && name === '--status') return console.log(JSON.stringify(youtubeStatus()));
  if (!args.length && name === '--auth') return connect(readClient());
  let dailyNewsSlug = '';
  const allArgs = [name, ...args].filter(x => x !== undefined);
  let targetName = '';
  const options = {};
  let dryRun = false;
  while (allArgs.length) {
    const flag = allArgs.shift();
    if (flag === '--daily-news' && allArgs.length) dailyNewsSlug = allArgs.shift();
    else if (flag === '--dry-run') dryRun = true;
    else if (flag === '--no-thumbnail') options.noThumbnail = true;
    else if (flag === '--privacy' && allArgs.length) options.privacy = allArgs.shift();
    else if (flag === '--publish-at' && allArgs.length) options.publishAt = allArgs.shift();
    else if (!flag.startsWith('-') && !targetName) targetName = flag;
    else throw new Error('Unknown or incomplete option: ' + flag);
  }
  if (!dailyNewsSlug && !targetName) throw new Error('Usage: youtube-upload.cjs --status | --auth | [--daily-news] <slug> [options]');
  const opts = uploadOptions(options);
  const client = dryRun ? null : readClient();
  const plan = dailyNewsSlug ? prepareDailyNewsUpload(dailyNewsSlug, opts) : prepareUpload(targetName, opts);
  if (dryRun) return console.log(JSON.stringify(plan, null, 2));
  await upload(client, plan);
}

module.exports = { youtubeStatus, uploadOptions, request, readClient, accessToken, api, uploadApi };
if (require.main === module) main(process.argv.slice(2)).catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});

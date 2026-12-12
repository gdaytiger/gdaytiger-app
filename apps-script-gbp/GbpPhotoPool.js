// ═══════════════════════════════════════════════════════════════════════════════
//  GbpPhotoPool.gs — Paul's gallery → Google Business Profile photo picker
//
//  The pool is a Drive folder (GBP_POOL_FOLDER_ID). The daily gallery check drops
//  one zip per Pic-Time set into it; gbpUnpackPool() unzips each into a subfolder
//  named after the set and trashes the zip.
//
//  TIGER OS asks for 5 random photos that haven't been posted or hidden yet
//  (action 'poolSuggest'), and posts the ones Jono ticks ('poolUpload').
//  Posted + hidden photo IDs live in the `google_photo_pool` block on the OS page.
//
//  gbpPhotoNudge() runs each morning: if no photo has gone onto the profile for
//  7+ days, it adds a normal one-off task "[YYYY-MM-DD] Add photos to Google" to
//  today's To Do (ADMIN) — not pinned; if missed it shows as missed like any task.
//  The task links to TIGER OS ?open=google and is removed once a photo goes up.
//  Dec 2026: while it's still open, each morning it moves to that day's page with
//  today's date, so it sits in today's To Do until a photo goes up.
//  13 Dec 2026: the task goes through TIGER OS (/api/script-task). The Daily To Do moved
//  to Supabase, so a task written straight onto the Notion day pages never showed.
// ═══════════════════════════════════════════════════════════════════════════════

var GBP_POOL_FOLDER_ID = '1CW2Vx-JY-PT9QE967icU23iGIjMCFidY';
var GBP_NUDGE_TEXT = 'Add photos to Google';
var GBP_NUDGE_DAYS = 7;

function gbpPoolState_() {
  var s = gbpReadOsBlock_('google_photo_pool') || {};
  return {
    used: s.used || [],                 // posted from the pool
    hidden: s.hidden || [],             // "don't show me this one"
    lastUploadAt: s.lastUploadAt || null,
    nudgeBlockId: s.nudgeBlockId || null,
    nudgeAt: s.nudgeAt || null,
    nudgeStore: s.nudgeStore || null,   // 'app' = made via /api/script-task; else an old Notion block
    poolSize: s.poolSize || 0,
    sets: s.sets || [],
    updated: s.updated || null
  };
}

function gbpSavePoolState_(s) {
  s.updated = new Date().toISOString();
  gbpWriteOsBlock_('google_photo_pool', s);
}

// ─── Unzip any set zips sitting in the pool ──────────────────────────────────
function gbpUnpackPool() {
  var root = DriveApp.getFolderById(GBP_POOL_FOLDER_ID);
  var zips = root.getFiles(), done = [];
  while (zips.hasNext()) {
    var f = zips.next();
    if (!/\.zip$/i.test(f.getName())) continue;
    var setName = f.getName().replace(/\.zip$/i, '');
    var dest = gbpChildFolder_(root, setName);
    var have = {};
    var it = dest.getFiles();
    while (it.hasNext()) have[it.next().getName()] = true;
    var blob = f.getBlob().setContentType('application/zip');
    Utilities.unzip(blob).forEach(function (b) {
      var name = String(b.getName()).split('/').pop();
      if (!name || name.charAt(0) === '.' || !/\.(jpe?g|png)$/i.test(name) || have[name]) return;
      dest.createFile(b.setName(name));
    });
    f.setTrashed(true);
    done.push(setName);
  }
  if (done.length) Logger.log('Unpacked: ' + done.join(', '));
  return done;
}

function gbpChildFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

// Every photo in the pool: [{ id, name, set }]
function gbpPoolPhotos_() {
  var root = DriveApp.getFolderById(GBP_POOL_FOLDER_ID), out = [];
  var folders = root.getFolders();
  while (folders.hasNext()) {
    var fo = folders.next(), files = fo.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      if (/^image\//.test(f.getMimeType())) out.push({ id: f.getId(), name: f.getName(), set: fo.getName() });
    }
  }
  return out;
}

// ─── 5 random photos not yet posted or hidden ────────────────────────────────
function gbpPoolSuggest_(p) {
  gbpUnpackPool();
  var s = gbpPoolState_();
  var skip = {};
  s.used.concat(s.hidden).concat((p && p.exclude) || []).forEach(function (id) { skip[id] = true; });
  var all = gbpPoolPhotos_();
  var fresh = all.filter(function (x) { return !skip[x.id]; });
  for (var i = fresh.length - 1; i > 0; i--) {            // shuffle
    var j = Math.floor(Math.random() * (i + 1)), t = fresh[i]; fresh[i] = fresh[j]; fresh[j] = t;
  }
  // Story tags (GbpStoryPhotos.js) ride along so TIGER OS can post with the matching Google category.
  var tags = typeof gbpStoryTagState_ === 'function' ? gbpStoryTagState_().tags : {};
  var pick = fresh.slice(0, (p && p.count) || 5).map(function (x) {
    x.thumb = gbpThumb_(x.id);
    x.tag = tags[x.id] || null;
    return x;
  });
  var sets = {}; all.forEach(function (x) { sets[x.set] = true; });
  s.poolSize = all.length; s.sets = Object.keys(sets).sort();
  gbpSavePoolState_(s);
  return {
    ok: true, photos: pick, remaining: fresh.length, poolSize: all.length,
    lastUploadAt: gbpLastProfilePhotoAt_(s)
  };
}

// Small JPEG preview as a data URI (Drive thumbnail, ~600px).
function gbpThumb_(id) {
  try {
    var tok = ScriptApp.getOAuthToken();
    var meta = JSON.parse(UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '?fields=thumbnailLink', {
      headers: { Authorization: 'Bearer ' + tok }, muteHttpExceptions: true
    }).getContentText());
    if (!meta.thumbnailLink) return null;
    var res = UrlFetchApp.fetch(meta.thumbnailLink.replace(/=s\d+$/, '=s600'), { headers: { Authorization: 'Bearer ' + tok }, muteHttpExceptions: true });
    if (res.getResponseCode() >= 400) return null;
    var blob = res.getBlob();
    return 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (e) {
    return null;
  }
}

// ─── Post the ticked photos ──────────────────────────────────────────────────
function gbpPoolUpload_(p) {
  var ids = (p && p.ids) || [];
  if (!ids.length) return { ok: false, error: 'no photos chosen' };
  var s = gbpPoolState_(), posted = [], failed = [];
  ids.forEach(function (id) {
    try {
      var blob = DriveApp.getFileById(id).getBlob();
      gbpUploadPhoto_({
        base64: Utilities.base64Encode(blob.getBytes()),
        mimeType: blob.getContentType() || 'image/jpeg',
        category: (p.categories && p.categories[id]) || p.category || 'FOOD_AND_DRINK'
      });
      posted.push(id);
      if (s.used.indexOf(id) < 0) s.used.push(id);
    } catch (e) {
      failed.push(String((e && e.message) || e));
    }
  });
  if (posted.length) {
    s.lastUploadAt = new Date().toISOString();
    gbpClearNudge_(s);
  }
  gbpSavePoolState_(s);
  return { ok: failed.length === 0, posted: posted.length, error: failed.length ? failed[0] : null };
}

function gbpPoolHide_(p) {
  var s = gbpPoolState_();
  ((p && p.ids) || []).forEach(function (id) { if (s.hidden.indexOf(id) < 0) s.hidden.push(id); });
  gbpSavePoolState_(s);
  return { ok: true };
}

// ─── Weekly nudge ─────────────────────────────────────────────────────────────
// Newest photo on the profile, from Google (covers photos added outside TIGER OS)
// and from our own record, whichever is later.
function gbpLastProfilePhotoAt_(s) {
  var newest = s && s.lastUploadAt ? s.lastUploadAt : null;
  try {
    var r = gbpFetch_(GBP_V4 + gbpLocation_() + '/media?pageSize=100');
    (r.mediaItems || []).forEach(function (m) {
      if (m.createTime && (!newest || m.createTime > newest)) newest = m.createTime;
    });
  } catch (e) { /* fall back to our own record */ }
  return newest;
}

function gbpPhotoNudge() {
  var s = gbpPoolState_();
  gbpDropNotionNudge_(s);
  var last = gbpLastProfilePhotoAt_(s);
  var days = last ? (Date.now() - new Date(last).getTime()) / 86400000 : 999;

  // A photo went up since the nudge — take the task away.
  if (s.nudgeBlockId && last && s.nudgeAt && last > s.nudgeAt) {
    gbpClearNudge_(s);
    gbpSavePoolState_(s);
    return;
  }
  if (days < GBP_NUDGE_DAYS) { Logger.log("Last profile photo " + Math.floor(days) + " day(s) ago — no nudge needed yet."); return; }

  var today = Utilities.formatDate(new Date(), 'Australia/Melbourne', 'yyyy-MM-dd');
  // One at a time: an open task already added today stays put; one from an earlier
  // day moves to today's page (deleted there, re-added here with today's date).
  if (s.nudgeBlockId && gbpTaskAlive_(s.nudgeBlockId)) {
    var addedOn = s.nudgeAt ? Utilities.formatDate(new Date(s.nudgeAt), 'Australia/Melbourne', 'yyyy-MM-dd') : '';
    if (addedOn === today) return;
    gbpClearNudge_(s);
  }
  var r = gbpScriptTask_({ action: 'add', date: today, text: GBP_NUDGE_TEXT, category: 'ADMIN' });
  if (r.id) { s.nudgeBlockId = r.id; s.nudgeAt = new Date().toISOString(); s.nudgeStore = 'app'; }
  gbpSavePoolState_(s);
  Logger.log(r.id ? 'Photo nudge added to today\'s To Do (last photo ' + Math.floor(days) + ' days ago).' : 'Photo nudge NOT added: ' + JSON.stringify(r));
}

function gbpClearNudge_(s) {
  if (!s.nudgeBlockId) return;
  try {
    if (s.nudgeStore === 'app') gbpScriptTask_({ action: 'delete', id: s.nudgeBlockId });
    else gbpNotion_('blocks/' + s.nudgeBlockId, 'delete');
  } catch (e) { /* already gone */ }
  s.nudgeBlockId = null; s.nudgeAt = null; s.nudgeStore = null;
}

// A nudge made before 13 Dec 2026 lives only on a Notion day page the app no longer
// reads — delete it so a visible one gets added in its place.
function gbpDropNotionNudge_(s) {
  if (!s.nudgeBlockId || s.nudgeStore === 'app') return;
  try { gbpNotion_('blocks/' + s.nudgeBlockId, 'delete'); } catch (e) { /* already gone */ }
  s.nudgeBlockId = null; s.nudgeAt = null;
  gbpSavePoolState_(s);
}

function gbpTaskAlive_(id) {
  try { return !!gbpScriptTask_({ action: 'alive', id: id }).alive; } catch (e) { return false; }
}

// Daily To Do via TIGER OS — works whichever task backend the app is on.
function gbpScriptTask_(payload) {
  var res = UrlFetchApp.fetch(GBP_TIGEROS_URL + '/api/script-task', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-gbp-secret': gbpProp_('GBP_SECRET') }, payload: JSON.stringify(payload)
  });
  var j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
  if (res.getResponseCode() >= 400) throw new Error('script-task ' + res.getResponseCode() + ': ' + (j.error || res.getContentText().slice(0, 200)));
  return j;
}

function gbpNotion_(path, method, body) {
  var opts = {
    method: method || 'get', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + gbpProp_('NOTION_API_KEY'), 'Notion-Version': '2022-06-28' }
  };
  if (body) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(body); }
  var res = UrlFetchApp.fetch('https://api.notion.com/v1/' + path, opts);
  if (res.getResponseCode() >= 400) throw new Error('Notion ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText() || '{}');
}


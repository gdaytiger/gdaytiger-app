// ═══════════════════════════════════════════════════════════════════════════════
//  GbpResearch.gs — Research agent "Review Miner" (Socials → Research in TigerOS).
//
//  Reads the latest Google reviews (last RR_DAYS days; at least the last RR_MIN if it's
//  been quiet) and has Claude pull out what customers praise, what they complain about,
//  and which menu items they mention — with a short real quote for each — plus one post
//  idea. Star counts are worked out here, not by Claude.
//  Writes a `research_reviews` JSON block on the OS page (read by /api/research).
//
//  SETUP (one-off): installResearchReviews — weekly trigger (Monday ~5am) and a first
//  run now. runResearchReviews to run it any time.
// ═══════════════════════════════════════════════════════════════════════════════

var RR_DAYS = 90;
var RR_MIN = 15;
var RR_MODEL = 'claude-opus-5-5';

function installResearchReviews() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runResearchReviews') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runResearchReviews').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(5).create();
  Logger.log('Review Miner: runs Mondays ~5am. Running now…');
  runResearchReviews();
}

function runResearchReviews() {
  var payload;
  try {
    var data = gbpFetch_(GBP_V4 + gbpLocation_() + '/reviews?pageSize=50&orderBy=' + encodeURIComponent('updateTime desc'));
    var all = (data.reviews || []).map(function (r) {
      return { stars: GBP_STARS[r.starRating] || 0, date: String(r.createTime || '').slice(0, 10), comment: String(r.comment || '').trim() };
    });
    var cutoff = new Date(Date.now() - RR_DAYS * 864e5).toISOString().slice(0, 10);
    var recent = all.filter(function (r) { return r.date >= cutoff; });
    if (recent.length < RR_MIN) recent = all.slice(0, RR_MIN);

    var stars = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, sum = 0;
    recent.forEach(function (r) { if (stars[r.stars] !== undefined) { stars[r.stars]++; sum += r.stars; } });
    var withText = recent.filter(function (r) { return r.comment; });

    payload = rrAnalyse_(withText);
    payload.reviews = recent.length;
    payload.withText = withText.length;
    payload.avg = recent.length ? Math.round(sum / recent.length * 10) / 10 : null;
    payload.stars = stars;
    payload.from = recent.length ? recent[recent.length - 1].date : null;
    payload.to = recent.length ? recent[0].date : null;
    payload.error = null;
  } catch (err) {
    payload = { error: String((err && err.message) || err) };
  }
  payload.updated = new Date().toISOString();
  Logger.log(JSON.stringify(payload, null, 1));
  gbpWriteOsBlock_('research_reviews', payload);
  return payload;
}

function rrAnalyse_(reviews) {
  if (!reviews.length) return { summary: 'No written reviews in this period.', praise: [], complaints: [], items: [], postIdea: '' };
  var key = gbpProp_('ANTHROPIC_API_KEY');
  if (!key) throw new Error('ANTHROPIC_API_KEY not set.');
  var list = reviews.map(function (r, i) { return (i + 1) + '. [' + r.stars + '★ ' + r.date + '] ' + r.comment; }).join('\n');
  var prompt = [
    "These are recent Google reviews for G'Day Tiger, a café in Cowes, Phillip Island (Victoria).",
    'Find the patterns. Count how many reviews mention each theme. Quotes must be copied exactly',
    'from a review (a few words to one sentence). Only include items actually named in the reviews.',
    'Use Australian English. Up to 4 praise themes (most mentioned first), up to 3 complaint',
    'themes (an empty list if there are none), up to 5 items.',
    '',
    list
  ].join('\n');

  // Structured outputs (output_config.format) guarantee valid JSON matching this schema, so quotes
  // inside review text can't break it. (Opus 5.5 rejects forced tool calls, so no tool_choice.)
  var theme = { type: 'object', additionalProperties: false, required: ['theme', 'count', 'quote'],
    properties: { theme: { type: 'string' }, count: { type: 'integer' }, quote: { type: 'string', description: 'exact words from one review' } } };
  var schema = {
    type: 'object', additionalProperties: false,
    required: ['summary', 'praise', 'complaints', 'items', 'postIdea'],
    properties: {
      summary: { type: 'string', description: 'one sentence: what stands out this period' },
      praise: { type: 'array', items: theme },
      complaints: { type: 'array', items: theme },
      items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'mentions', 'sentiment'],
        properties: { name: { type: 'string' }, mentions: { type: 'integer' }, sentiment: { type: 'string', enum: ['positive', 'mixed', 'negative'] } } } },
      postIdea: { type: 'string', description: 'one Instagram post idea that uses what customers love, in one sentence' }
    }
  };

  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    // max_tokens covers Opus 5.5's thinking as well as the answer.
    payload: JSON.stringify({ model: RR_MODEL, max_tokens: 8000,
      output_config: { format: { type: 'json_schema', schema: schema } },
      messages: [{ role: 'user', content: prompt }] }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('Anthropic ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  var body = JSON.parse(res.getContentText());
  if (body.stop_reason !== 'end_turn') throw new Error('Claude stopped early (' + body.stop_reason + ') — no findings saved.');
  var text = (body.content || []).filter(function (c) { return c.type === 'text'; }).map(function (c) { return c.text; }).join('');
  var out = JSON.parse(text);
  return {
    summary: String(out.summary || ''),
    praise: (out.praise || []).slice(0, 4),
    complaints: (out.complaints || []).slice(0, 3),
    items: (out.items || []).slice(0, 5),
    postIdea: String(out.postIdea || ''),
  };
}

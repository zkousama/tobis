// Reads a TikTok account that films whole bus routes (@salah.barni7) into the council's inbox, through
// Apify's TikTok scrapers, to check routes and stops by eye and ear. Needs an Apify API token in APIFY_TOKEN.
//
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs [videos, default 300]
//     every video: caption, date, views, and TikTok's own subtitles where the video has them
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --transcribe <video url> [<video url> ...]
//     speech-to-text for those videos (about $0.05 a minute of video on the free plan)
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --own-voice <minutes>
//     speech-to-text for the videos that use his own sound (the others play someone's music),
//     longest-watched first, until <minutes> of video: run the full read first
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --search [videos per search, default 25]
//     other accounts: Agadir bus searches and hashtags (SEARCHES below), into tiktok-search.json
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --sources [videos per account, default 30]
//     the accounts kept as regular sources (SOURCES below), newest first, into tiktok-sources.json
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --comments <video url> [<video url> ...]
//     what people say under those videos, into tiktok-comments.json (about $0.00125 a comment on the free plan)
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --comments his
//     the same, under every video of his read so far whose comments aren't in yet
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --comments --from-run <run id>
//     an earlier comment run read again (free), e.g. one stopped when the month's credit ran out
// Every run ends with what it cost; `bun run apify:usage` shows the month.
//   APIFY_TOKEN=... node scripts/fetch-tiktok.mjs --from-run <run id>
//     reads an earlier run's results again (free: nothing is scraped or transcribed)
//
// The videos stay his: nothing from them is published or copied into the app. Only the videos' own
// data is kept, and with --comments what was said under them: the words, the date and the likes, never
// who said it (no names, ids or pictures; only whether it's the video's own author). Subtitle links expire,
// so their text is read now.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";

export const ACCOUNT = "salah.barni7";
const DIR = "data/council/inbox";
const OUT = `${DIR}/tiktok-${ACCOUNT}.json`;
const OUT_SEARCH = `${DIR}/tiktok-search.json`;
const OUT_SOURCES = `${DIR}/tiktok-sources.json`;
const OUT_COMMENTS = `${DIR}/tiktok-comments.json`;
const COMMENTS_PER_VIDEO = 100;

/** A comment as kept: what was said and how it was received, not who said it. */
export function keepComment(item) {
  const video = item.videoWebUrl ?? item.postUrl ?? item.submittedVideoUrl ?? "";
  const owner = /tiktok\.com\/@([\w.]+)\//.exec(video)?.[1];
  return {
    id: String(item.cid ?? item.id ?? ""),
    video,
    time: item.createTimeISO ?? (item.createTime ? new Date(item.createTime * 1000).toISOString() : undefined),
    text: item.text ?? "",
    likes: item.diggCount ?? 0,
    replies: item.replyCommentTotal ?? 0,
    reply: Boolean(item.repliesToId),
    byAuthor: Boolean(owner && item.uniqueId === owner),
  };
}
// Accounts read once a month as sources (chosen 2026-12-08). What they say is a claim of the type given:
// a rider's report never changes the data alone.
export const SOURCES = {
  souhail_30186: "rider", // passes on ALSA's announcements: new lines, route changes, night buses
  agadirotrement: "rider", // practical tips in French: Aerobus, beach lines, Trambus fares
  "magadir.magazine": "press", // local news
  "amalway.agadir": "rider", // signs as Agadir Mobilité; kept as a rider until shown to be official
};
// What riders and bus fans post under: the lines, the Trambus, the airport bus, and the open questions.
export const SEARCHES = {
  searchQueries: ["طوبيس أكادير", "حافلات أكادير", "أمل واي أكادير", "amalway agadir", "bus agadir alsa", "طوبيس 37 أكادير", "مطار أكادير طوبيس", "8B أكادير", "باص واي أكادير", "محطات أمل واي"],
  hashtags: ["amalway", "amalwayagadir", "طوبيس_أكادير", "حافلات_أكادير", "busway_agadir"],
};

/** WebVTT or SRT as lines of "m:ss text", without cue numbers or styling. */
export function subtitleText(raw) {
  const out = [];
  let at = null;
  for (const line of String(raw).replace(/\r/g, "").split("\n")) {
    const t = line.trim();
    const cue = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,]\d{3}\s+-->/);
    if (cue) {
      const s = Number(cue[1] ?? 0) * 3600 + Number(cue[2]) * 60 + Number(cue[3]);
      at = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      continue;
    }
    if (!t || t === "WEBVTT" || /^\d+$/.test(t) || /^(NOTE|STYLE|Kind:|Language:)/.test(t)) continue;
    const text = t.replace(/<[^>]+>/g, "").trim();
    if (text && out.at(-1)?.text !== text) out.push({ at, text });
  }
  return out.map((x) => (x.at ? `${x.at} ${x.text}` : x.text)).join("\n");
}

/** Wherever the scraper puts subtitles or a transcript: every {downloadLink|url, language} it gives. */
export function subtitleRefs(item) {
  const refs = [];
  const walk = (o, key = "") => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) return o.forEach((x) => walk(x, key));
    const link = o.downloadLink ?? o.url;
    if (/subtitle|transcri/i.test(key) && typeof link === "string") refs.push({ language: o.language ?? o.lang ?? "", source: o.sourceUnabbreviated ?? o.source ?? "", link });
    for (const [k, v] of Object.entries(o)) walk(v, /subtitle|transcri/i.test(k) ? k : key);
  };
  walk(item);
  return refs;
}
/** Transcript text the scraper may return inline rather than as a link, at any depth. */
export function inlineTranscript(item) {
  let found;
  const walk = (o, key = "") => {
    if (found || o == null) return;
    if (typeof o === "string") {
      if (/transcri/i.test(key) && o.trim() && !/^https?:\/\//.test(o.trim())) found = o.trim();
      return;
    }
    if (Array.isArray(o)) {
      // A transcript given as segments: [{text, start}, ...]
      if (/transcri/i.test(key) && o.length && o.every((x) => typeof x?.text === "string")) found = o.map((x) => x.text.trim()).filter(Boolean).join("\n");
      else o.forEach((x) => walk(x, key));
      return;
    }
    if (typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, /transcri/i.test(k) ? k : key || "");
  };
  walk(item);
  return found;
}

/** The video's sound is the account's own recording, not a song or someone else's sound. */
export function ownSound(item) {
  const m = item.musicMeta ?? {};
  const names = [item.authorMeta?.name, item.authorMeta?.nickName].filter(Boolean).map((n) => String(n).toLowerCase());
  return Boolean(m.musicOriginal) && names.includes(String(m.musicAuthor ?? "").toLowerCase());
}
/** Videos worth transcribing: his own sound, no subtitles yet, most watched first, within a minute budget. */
export function pickOwnVoice(videos, minutes) {
  const out = [];
  let used = 0;
  for (const v of [...videos].filter((x) => x.sound?.own && !x.transcript && !x.subtitles?.length).sort((a, b) => (b.plays ?? 0) - (a.plays ?? 0))) {
    const m = Math.ceil((v.seconds ?? 60) / 60);
    if (used + m > minutes) continue;
    used += m;
    out.push(v);
  }
  return { videos: out, minutes: used };
}

/** Links to a transcript the scraper stored (videoMeta.transcriptionLink: Apify's own storage, needs the token). */
export function transcriptLinks(item) {
  const out = [];
  const walk = (o, key = "") => {
    if (o == null) return;
    if (typeof o === "string") {
      if (/transcri/i.test(key) && /^https?:\/\//.test(o)) out.push(o);
    } else if (Array.isArray(o)) o.forEach((x) => walk(x, key));
    else if (typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, k);
  };
  walk(item);
  return out;
}
/** A stored transcript as text: plain text, WebVTT/SRT, or JSON with text or segments. */
export function transcriptText(body) {
  const raw = String(body).trim();
  if (/^[[{]/.test(raw)) {
    try {
      const j = JSON.parse(raw);
      const segs = Array.isArray(j) ? j : (j.segments ?? j.results ?? j.chunks);
      if (Array.isArray(segs) && segs.some((x) => typeof x?.text === "string")) return segs.map((x) => String(x.text ?? "").trim()).filter(Boolean).join("\n");
      if (typeof j.text === "string") return j.text.trim();
      if (typeof j.transcript === "string") return j.transcript.trim();
      if (typeof j.transcription === "string") return j.transcription.trim();
    } catch {}
  }
  return /-->/.test(raw) ? subtitleText(raw) : raw;
}

/** A video as the inbox keeps it. */
export function keep(item) {
  const id = String(item.id ?? item.webVideoUrl?.match(/video\/(\d+)/)?.[1] ?? "");
  return {
    id,
    url: item.webVideoUrl ?? `https://www.tiktok.com/@${item.authorMeta?.name ?? ACCOUNT}/video/${id}`,
    author: item.authorMeta?.name,
    time: item.createTimeISO ?? (item.createTime ? new Date(item.createTime * 1000).toISOString() : undefined),
    text: item.text ?? "",
    hashtags: (item.hashtags ?? []).map((h) => h.name ?? h).filter(Boolean),
    seconds: item.videoMeta?.duration,
    plays: item.playCount,
    // His own sound means he may be speaking; someone else's is music laid over the ride.
    sound: item.musicMeta ? { name: item.musicMeta.musicName ?? "", author: item.musicMeta.musicAuthor ?? "", own: ownSound(item) } : undefined,
    subtitles: [],
    transcript: inlineTranscript(item),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const token = process.env.APIFY_TOKEN;
  if (!token) throw new Error("set APIFY_TOKEN (Apify console → Settings → API & Integrations)");
  // `--comments --from-run <id>` reads an earlier comment run again (free).
  if (process.argv[2] === "--comments" && process.argv[3] === "--from-run") process.argv.splice(2, 3, "--from-run", process.argv[4], "--comments");
  const fromRun = process.argv[2] === "--from-run" ? process.argv[3] : undefined;
  if (process.argv[2] === "--from-run" && !/^\w+$/.test(fromRun ?? "")) throw new Error("give the run id Apify printed");
  const comments = process.argv[2] === "--comments" || (fromRun !== undefined && process.argv[4] === "--comments");
  const sources = process.argv[2] === "--sources";
  const search = process.argv[2] === "--search" || sources;
  const out = sources ? OUT_SOURCES : search ? OUT_SEARCH : OUT;
  const own = process.argv[2] === "--own-voice";
  const transcribe = process.argv[2] === "--transcribe" || own;
  let urls = process.argv[2] === "--transcribe" || (comments && !fromRun) ? process.argv.slice(3) : [];
  if (comments && urls.length === 1 && urls[0] === "his") {
    if (!existsSync(OUT)) throw new Error(`run the full read first (no ${OUT} yet)`);
    const done = new Set((existsSync(OUT_COMMENTS) ? JSON.parse(readFileSync(OUT_COMMENTS, "utf8")) : []).map((c) => c.video.split("?")[0]));
    urls = JSON.parse(readFileSync(OUT, "utf8")).map((v) => v.url).filter((u) => u && !done.has(u.split("?")[0]));
    if (!urls.length) throw new Error("every video of his already has its comments read");
  }
  if (own) {
    const budget = Number(process.argv[3]);
    if (!(budget > 0)) throw new Error("give a budget in minutes of video, e.g. --own-voice 60");
    if (!existsSync(OUT)) throw new Error(`run the full read first (no ${OUT} yet)`);
    const pick = pickOwnVoice(JSON.parse(readFileSync(OUT, "utf8")), budget);
    if (!pick.videos.length) throw new Error("no video with his own sound is left to transcribe within that budget");
    urls = pick.videos.map((v) => v.url);
    console.log(`transcribing ${urls.length} videos, ${pick.minutes} minutes of video (about $${(pick.minutes * 0.048).toFixed(2)} on the free plan)`);
  }
  if ((transcribe || (comments && !fromRun)) && !urls.length) throw new Error(`give the video links to ${comments ? "read the comments of" : "transcribe"}`);
  if (comments && !fromRun) console.log(`reading up to ${COMMENTS_PER_VIDEO} comments and 3 replies each under ${urls.length} videos (at most about $${(urls.length * COMMENTS_PER_VIDEO * 4 * 0.00125).toFixed(2)}, usually far less, on the free plan)`);
  if (urls.some((u) => !/^https:\/\/(www\.)?tiktok\.com\/@[\w.]+\/video\/\d+/.test(u))) throw new Error("those aren't TikTok video links");
  const count = transcribe ? urls.length : search ? Number(process.argv[3] || (sources ? 30 : 25)) : Number(process.argv[2] || 300);
  if (sources) console.log(`reading ${Object.keys(SOURCES).length} accounts, up to ${Object.keys(SOURCES).length * count} videos (about $${(Object.keys(SOURCES).length * count * 0.003).toFixed(2)} on the free plan)`);
  else if (search) {
    const n = (SEARCHES.searchQueries.length + SEARCHES.hashtags.length) * count;
    console.log(`searching ${SEARCHES.searchQueries.length} phrases and ${SEARCHES.hashtags.length} hashtags, up to ${n} videos (about $${(n * 0.003).toFixed(2)} on the free plan)`);
  }

  const api = (path, init = {}) =>
    fetch(`https://api.apify.com/v2${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) });
  const [actor, input] = comments
    ? ["clockworks~tiktok-comments-scraper", { postURLs: urls, commentsPerPost: COMMENTS_PER_VIDEO, maxRepliesPerComment: 3 }]
    : sources
    ? ["clockworks~tiktok-profile-scraper", { profiles: Object.keys(SOURCES), resultsPerPage: count, profileSorting: "latest", downloadSubtitlesOptions: "DOWNLOAD_SUBTITLES", shouldDownloadVideos: false }]
    : search
    ? ["clockworks~tiktok-scraper", { ...SEARCHES, resultsPerPage: count, searchSection: "/video", downloadSubtitlesOptions: "DOWNLOAD_SUBTITLES", shouldDownloadVideos: false }]
    : transcribe
    ? ["clockworks~tiktok-scraper", { postURLs: urls, resultsPerPage: urls.length, downloadSubtitlesOptions: "TRANSCRIBE_ALL_VIDEOS", shouldDownloadVideos: false }]
    : ["clockworks~tiktok-profile-scraper", { profiles: [ACCOUNT], resultsPerPage: count, profileSorting: "latest", downloadSubtitlesOptions: "DOWNLOAD_SUBTITLES", shouldDownloadVideos: false }];
  let run;
  if (fromRun) run = (await (await api(`/actor-runs/${fromRun}`)).json()).data;
  else {
    const started = await api(`/acts/${actor}/runs`, { method: "POST", body: JSON.stringify(input) });
    if (!started.ok) throw new Error(`Apify answered ${started.status}: ${(await started.text()).slice(0, 300)}`);
    run = (await started.json()).data;
  }
  if (!run) throw new Error(`no run ${fromRun} on this Apify account`);
  const until = Date.now() + 30 * 60_000;
  while (["READY", "RUNNING"].includes(run.status)) {
    if (Date.now() > until) throw new Error(`the scrape (${run.id}) is still running after 30 minutes`);
    await new Promise((r) => setTimeout(r, 10_000));
    run = (await (await api(`/actor-runs/${run.id}`)).json()).data;
  }
  // A comment read stopped early (the month's credit ran out, or it took too long) still keeps what it got.
  if (run.status !== "SUCCEEDED" && !(comments && ["ABORTED", "TIMED-OUT"].includes(run.status))) throw new Error(`the scrape (${run.id}) ended ${run.status}`);
  if (run.status !== "SUCCEEDED") console.log(`the comment read (${run.id}) ended ${run.status}: keeping what it got`);
  const items = await (await api(`/datasets/${run.defaultDatasetId}/items?clean=true`)).json();
  // What this run cost: its total, which already holds the scraper's per-item charges.
  const full = (await (await api(`/actor-runs/${run.id}`)).json()).data ?? run;
  const cost = full.usageTotalUsd ?? Object.values(full.eventUsage ?? {}).reduce((n, e) => n + (e.eventTotalUsd ?? 0), 0);
  console.log(`this run cost $${cost.toFixed(3)}`);
  if (comments) {
    // Nothing of the scraper's own answer is saved here: it names every commenter.
    const before = existsSync(OUT_COMMENTS) ? JSON.parse(readFileSync(OUT_COMMENTS, "utf8")) : [];
    const byId = new Map(before.map((c) => [c.id, c]));
    const all0 = items.map(keepComment);
    const kept = all0.filter((c) => c.id && c.text);
    const noId = all0.filter((c) => !c.id).length, noText = all0.filter((c) => c.id && !c.text).length;
    if (noId || noText) console.log(`${items.length} items: ${noId} without an id and ${noText} without text were left out (fields seen on them: ${[...new Set(items.filter((x, i) => !all0[i].id || !all0[i].text).flatMap((x) => Object.keys(x)))].filter((k) => !/name|nick|avatar|uid|uniqueId|user/i.test(k)).join(", ")})`);
    for (const c of kept) byId.set(c.id, c);
    const all = [...byId.values()].sort((a, b) => a.video.localeCompare(b.video) || String(a.time).localeCompare(String(b.time)));
    await mkdir(DIR, { recursive: true });
    await writeFile(OUT_COMMENTS, JSON.stringify(all, null, 2) + "\n");
    console.log(`${kept.length} comments read (run ${run.id}); ${all.length} in ${OUT_COMMENTS}`);
    process.exit(0);
  }
  // The scraper's own answer, minus comments and other accounts, to see where it puts things.
  await mkdir(DIR, { recursive: true });
  await writeFile(`${DIR}/tiktok-run-${run.id}.json`, JSON.stringify(items.map(({ comments: _comments, authorMeta, ...rest }) => ({ ...rest, author: authorMeta?.name })), null, 2) + "\n");

  const videos = [];
  for (const item of items) {
    if (!search && item.authorMeta?.name && item.authorMeta.name !== ACCOUNT) continue;
    const v = keep(item);
    if (!v.id) continue;
    for (const ref of subtitleRefs(item)) {
      try {
        const res = await fetch(ref.link, { signal: AbortSignal.timeout(30_000) });
        if (res.ok) v.subtitles.push({ language: ref.language, source: ref.source, text: subtitleText(await res.text()) });
      } catch {}
    }
    for (const link of transcriptLinks(item)) {
      try {
        const res = link.startsWith("https://api.apify.com/") ? await api(link.slice("https://api.apify.com/v2".length)) : await fetch(link, { signal: AbortSignal.timeout(30_000) });
        const text = res.ok ? transcriptText(await res.text()) : "";
        if (text) v.transcript = text;
        else console.log(`no transcript at ${link} (${res.status})`);
      } catch (e) {
        console.log(`couldn't read ${link}: ${e.message}`);
      }
    }
    videos.push(v);
  }

  // Add to what was read before: a transcript run fills in videos the full read already has.
  const before = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : [];
  const byId = new Map(before.map((v) => [v.id, v]));
  for (const v of videos) {
    const old = byId.get(v.id);
    byId.set(v.id, old ? { ...old, ...v, subtitles: v.subtitles.length ? v.subtitles : old.subtitles, transcript: v.transcript ?? old.transcript } : v);
  }
  const all = [...byId.values()].sort((a, b) => String(b.time).localeCompare(String(a.time)));
  await mkdir(DIR, { recursive: true });
  await writeFile(out, JSON.stringify(all, null, 2) + "\n");
  const withSubs = videos.filter((v) => v.subtitles.length || v.transcript).length;
  console.log(`${videos.length} videos read (${withSubs} with subtitles or a transcript, run ${run.id}); ${all.length} in ${out}`);
  if (!transcribe && !search && videos.length && !withSubs) console.log("No video has TikTok subtitles: try --transcribe on 3 route videos to see if speech-to-text understands him.");
}

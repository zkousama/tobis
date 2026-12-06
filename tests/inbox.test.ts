import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs build script
import { extract, todo } from "../scripts/inbox-extract.mjs";

const known = { lines: ["2", "6", "8", "27", "BHNS"], stops: ["Terminus CHU", "Taoukt terminus", "Fac De Sciences", "Fac De Sciences 2", "Anza"] };

test("a French post about a route change: lines, stops, date, a route claim to complete", () => {
  const post = "Chers clients, à partir du 15/03/2026 les lignes 2 et 6 sont prolongées jusqu'au Terminus CHU, en passant par Taoukt terminus.";
  const r = extract(post, known);
  assert.deepEqual(r.lines, ["2", "6"]);
  assert.deepEqual(r.stops.sort(), ["Taoukt terminus", "Terminus CHU"]);
  assert.deepEqual(r.dates, ["2026-03-15"]);
  assert.ok(r.kinds.includes("route"));
  assert.equal(r.claims.length, 2);
  assert.equal(r.claims[0].source.date, "2026-03-15");
  assert.ok(todo(r.claims).length > 0, "the link and the wording still need a person");
});

test("an Arabic post about a fare: the line and its new price", () => {
  const r = extract("إخبار: ابتداء من اليوم ثمن التذكرة في الخط 27 هو 5 درهم", known);
  assert.deepEqual(r.lines, ["27"]);
  assert.deepEqual(r.prices, [5]);
  assert.deepEqual(r.claims.map((c: { fact: string; value: unknown }) => [c.fact, c.value]), [["line:27:fare", 5]]);
});

test("a withdrawn line, and a stop name inside a longer one isn't counted twice", () => {
  const r = extract("La ligne L8 est supprimée. Desserte de Fac De Sciences 2 assurée par la ligne 27.", known);
  assert.deepEqual(r.stops, ["Fac De Sciences 2"]);
  assert.ok(r.claims.some((c: { fact: string; value: unknown }) => c.fact === "line:8:runs" && c.value === false));
});

test("lines that don't exist in the network are ignored", () => {
  assert.deepEqual(extract("ligne 999 et ligne 2", known).lines, ["2"]);
});

test("an Amalway post is about the Trambus unless it names a line", () => {
  const known = { lines: ["BHNS", "8B", "6"], stops: [] };
  assert.deepEqual(extract("Nouveaux horaires à partir du 01/12/2026 : premier départ à 05:30", known, "Amalway Facebook").lines, ["BHNS"]);
  assert.equal(extract("Nouveaux horaires", known, "Amalway Facebook").claims.length, 0);
  assert.deepEqual(extract("Correspondance ligne 8B et Trambus au Port", known, "ALSA Facebook").lines.sort(), ["8B", "BHNS"]);
});

test("Facebook reads go in three-month windows, and keep a post's permanent link", async () => {
  // @ts-expect-error: a plain .mjs script
  const { windows, keep } = await import("../scripts/fetch-facebook.mjs");
  const w = windows(new Date("2026-01-01T00:00:00Z"), new Date("2026-11-08T12:00:00Z"));
  assert.deepEqual(w[0], { from: "2026-08-09", to: "2026-11-09" });
  assert.equal(w.at(-1).from, "2026-01-01");
  assert.equal(w.length, 4);
  const p = keep({ postId: "1536171421888126", facebookId: "100064858474347", url: "https://www.facebook.com/x/posts/pfbid0abc?x=1", time: "2026-10-12T18:36:13.000Z", text: "t", topComments: [{ profileName: "someone" }] }, "ALSA Facebook");
  assert.equal(p.url, "https://www.facebook.com/100064858474347/posts/1536171421888126");
  assert.equal(JSON.stringify(p).includes("someone"), false);
});

test("line refs with a letter, and ALSA's L-numbers, in French and Arabic", () => {
  const known = { lines: ["8B", "342", "31", "BHNS"], stops: [] };
  assert.deepEqual(extract("الخط 8B يغير مساره", known).lines, ["8B"]);
  assert.deepEqual(extract("Lancement de la ligne L342 et de la ligne 31", known).lines.sort(), ["31", "342"]);
  assert.deepEqual(extract("خط جديد L342 بين أمسكرود وتيكيوين", known).lines, ["342"]);
});

test("TikTok reads keep the video's own data, and subtitles as timed lines", async () => {
  // @ts-expect-error: a plain .mjs script
  const { keep, subtitleRefs, subtitleText } = await import("../scripts/fetch-tiktok.mjs");
  const item = {
    id: "7300000000000000001",
    webVideoUrl: "https://www.tiktok.com/@salah.barni7/video/7300000000000000001",
    createTimeISO: "2026-11-30T10:00:00.000Z",
    text: "خط رقم 2 من البداية إلى النهاية",
    hashtags: [{ name: "أكادير" }],
    playCount: 1200,
    videoMeta: { duration: 600, subtitleLinks: [{ language: "ara-SA", downloadLink: "https://v.tiktok/x.vtt", source: "ASR", sourceUnabbreviated: "automatic speech recognition" }] },
    authorMeta: { name: "salah.barni7" },
    comments: [{ uniqueId: "someone" }],
  };
  const v = keep(item);
  assert.equal(v.id, "7300000000000000001");
  assert.equal(v.seconds, 600);
  assert.deepEqual(v.hashtags, ["أكادير"]);
  assert.equal(JSON.stringify(v).includes("someone"), false);
  assert.deepEqual(subtitleRefs(item), [{ language: "ara-SA", source: "automatic speech recognition", link: "https://v.tiktok/x.vtt" }]);
  const vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nالخط جوج\n\n2\n00:01:05.500 --> 00:01:07.000\n<c>محطة تالبرجت</c>\n";
  assert.equal(subtitleText(vtt), "0:01 الخط جوج\n1:05 محطة تالبرجت");
});

test("TikTok: only videos in his own voice are sent for speech-to-text, within the minutes asked", async () => {
  // @ts-expect-error: a plain .mjs script
  const { ownSound, pickOwnVoice } = await import("../scripts/fetch-tiktok.mjs");
  assert.equal(ownSound({ authorMeta: { name: "salah.barni7", nickName: "bihi tays" }, musicMeta: { musicOriginal: true, musicAuthor: "bihi tays" } }), true);
  assert.equal(ownSound({ authorMeta: { name: "salah.barni7", nickName: "bihi tays" }, musicMeta: { musicOriginal: true, musicAuthor: "SAAD" } }), false);
  const v = (id: string, seconds: number, plays: number, own: boolean, extra = {}) => ({ id, url: id, seconds, plays, sound: { own }, subtitles: [], ...extra });
  const pick = pickOwnVoice([v("a", 600, 10, true), v("b", 300, 50, true), v("c", 60, 99, false), v("d", 120, 5, true, { transcript: "x" }), v("e", 200, 1, true)], 10);
  assert.deepEqual(pick.videos.map((x: { id: string }) => x.id), ["b", "e"]);
  assert.equal(pick.minutes, 9);
});

test("TikTok transcripts are found wherever the scraper puts them", async () => {
  // @ts-expect-error: a plain .mjs script
  const { inlineTranscript } = await import("../scripts/fetch-tiktok.mjs");
  assert.equal(inlineTranscript({ transcript: "محطة النجاح" }), "محطة النجاح");
  assert.equal(inlineTranscript({ videoMeta: { transcription: { text: "x", url: "https://a" } } }), "x");
  assert.equal(inlineTranscript({ transcription: [{ text: "محطة " }, { text: "الوفاء" }] }), "محطة\nالوفاء");
  assert.equal(inlineTranscript({ transcriptUrl: "https://a/b.vtt" }), undefined);
});

test("TikTok: Apify's stored transcripts are found and read as text", async () => {
  // @ts-expect-error: a plain .mjs script
  const { transcriptLinks, transcriptText } = await import("../scripts/fetch-tiktok.mjs");
  const link = "https://api.apify.com/v2/key-value-stores/abc/records/transcription-x";
  assert.deepEqual(transcriptLinks({ videoMeta: { transcriptionLink: link, coverUrl: "https://c" } }), [link]);
  assert.equal(transcriptText("محطة النجاح"), "محطة النجاح");
  assert.equal(transcriptText(JSON.stringify({ segments: [{ text: " محطة " }, { text: "الوفاء" }] })), "محطة\nالوفاء");
  assert.equal(transcriptText(JSON.stringify({ text: "x" })), "x");
  assert.equal(transcriptText("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nمحطة\n"), "0:01 محطة");
});

test("stop photos: the closest per drive, facing the stop first", async () => {
  // @ts-expect-error: a plain .mjs script
  const { pickPhotos, box, bearing, metres } = await import("../scripts/stop-photos.mjs");
  const stop: [number, number] = [-9.5447, 30.3973];
  const at = (dx: number, dy: number) => [stop[0] + dx / (111_320 * Math.cos((stop[1] * Math.PI) / 180)), stop[1] + dy / 111_320];
  const im = (id: string, sequence: string, dx: number, dy: number, compass_angle: number) => ({ id, sequence, compass_angle, captured_at: 1, geometry: { coordinates: at(dx, dy) } });
  const picks = pickPhotos(
    [
      im("a1", "a", 0, -10, 0), // 10 m south, facing north: at the stop
      im("a2", "a", 0, -5, 0), // same drive, closer: this one is kept for drive a
      im("b1", "b", 0, -8, 180), // 8 m south, facing away
      im("c1", "c", 15, 0, 270), // 15 m east, facing west: at the stop
    ],
    stop,
  );
  assert.deepEqual(picks.map((p: { im: { id: string } }) => p.im.id), ["a2", "c1", "b1"]);
  assert.equal(Math.round(bearing(stop, at(0, 100) as [number, number])), 0);
  assert.equal(Math.round(bearing(stop, at(100, 0) as [number, number])), 90);
  const [w, s, e, n] = box(stop, 40).split(",").map(Number);
  assert.ok(Math.abs(metres([w, stop[1]], [e, stop[1]]) - 80) < 1 && Math.abs(metres([stop[0], s], [stop[0], n]) - 80) < 1);
});

-- How many phones opened Tobis each day (functions/api/opens.js): counts only. One tick per phone per
-- day; no row per phone, nothing about who or where.
CREATE TABLE IF NOT EXISTS opens (
  day TEXT NOT NULL,          -- YYYY-MM-DD, on the phone
  lang TEXT NOT NULL,         -- the app's language: fr, ar or en
  installed INTEGER NOT NULL, -- 1 when opened as the installed app, 0 in a browser tab
  n INTEGER NOT NULL,         -- phones
  PRIMARY KEY (day, lang, installed)
);

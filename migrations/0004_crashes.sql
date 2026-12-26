-- What breaks in the app on riders' phones (functions/api/crashes.js): counts only. No row per phone,
-- nothing about who or where.
CREATE TABLE IF NOT EXISTS crashes (
  day TEXT NOT NULL,     -- YYYY-MM-DD, on the phone
  version TEXT NOT NULL, -- the app's version, '' when it broke before that was known
  browser TEXT NOT NULL, -- the kind of browser: "iOS 17", "Android Chrome 142"
  what TEXT NOT NULL,    -- the error's words, with typed text and numbers taken out
  place TEXT NOT NULL,   -- where in the code: file:line:column, or "start"
  n INTEGER NOT NULL,    -- times
  PRIMARY KEY (day, version, browser, what, place)
);

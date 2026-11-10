-- What riders report from a line or a stop (functions/api/reports.js). Nothing about who sent it.
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,     -- "missed" (the bus didn't come), "moved" (the stop moved), "route" (the route is wrong), "other"
  line TEXT,              -- the line's ref, sent from a line
  stop TEXT,              -- the stop's id, sent from a stop
  text TEXT,              -- the rider's sentence, at most 500 characters
  day TEXT NOT NULL,      -- YYYY-MM-DD, on the rider's phone
  version TEXT            -- the app's build
);
CREATE INDEX IF NOT EXISTS reports_day ON reports (day);

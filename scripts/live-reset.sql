DELETE FROM live_messages;
UPDATE live_streams SET status = 'idle', ended_at = NULL, started_at = NULL WHERE slug = 'main';
SELECT slug, status, started_at, ended_at FROM live_streams;
SELECT COUNT(*) AS msgs FROM live_messages;

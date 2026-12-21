/* Private report of completed Seoul days. No identifiers leave D1. */
WITH bounds AS (
    SELECT date('now','+9 hours') AS today,
        unixepoch(date('now','+9 hours'),'-28 days','-9 hours')*1000 AS first_ms
), events AS (
    SELECT visitor,event,at,day FROM arcade_engagement_events,bounds
    WHERE at>=first_ms AND day<today AND event GLOB 'market_*' AND trust='client_reported'
), starts AS (
    SELECT visitor, min(at) AS arrived FROM events WHERE event='market_arrived' GROUP BY visitor
), previews AS (
    SELECT visitor, min(at) AS preview FROM events JOIN starts USING(visitor)
    WHERE event='market_daily_preview' AND at>=arrived GROUP BY visitor
), setups AS (
    SELECT visitor, min(at) AS setup FROM events JOIN previews USING(visitor)
    WHERE event='market_daily_setup' AND at>=preview GROUP BY visitor
), saves AS (
    SELECT visitor, min(day) AS saved FROM events JOIN setups USING(visitor)
    WHERE event='market_daily_saved' AND at>=setup GROUP BY visitor
), eligible AS (
    SELECT visitor,saved FROM saves,bounds WHERE date(saved,'+7 days')<today
), returns AS (
    SELECT DISTINCT visitor FROM events JOIN eligible USING(visitor)
    WHERE event='market_daily_opened' AND day BETWEEN date(saved,'+1 day') AND date(saved,'+7 days')
), tools AS (
    SELECT visitor,min(at) AS tried FROM events JOIN starts USING(visitor)
    WHERE event='market_tool_preview' AND at>=arrived GROUP BY visitor
), radar AS (
    SELECT visitor,min(at) AS viewed FROM events JOIN starts USING(visitor)
    WHERE event='market_radar_view' AND at>=arrived GROUP BY visitor
), reviews AS (
    SELECT visitor,min(at) AS reviewed FROM events JOIN radar USING(visitor)
    WHERE event='market_radar_review' AND at>=viewed GROUP BY visitor
)
SELECT date(today,'-28 days') AS first_kst, date(today,'-1 day') AS last_kst,
    (SELECT count(*) FROM starts) AS arrivals,
    (SELECT count(*) FROM previews) AS daily_preview,
    (SELECT count(*) FROM setups) AS daily_setup,
    (SELECT count(*) FROM saves) AS daily_saved,
    (SELECT count(*) FROM eligible) AS eligible_7d,
    (SELECT count(*) FROM returns) AS opened_days_1_to_7,
    (SELECT count(*) FROM tools) AS tool_preview,
    (SELECT count(DISTINCT visitor) FROM events JOIN tools USING(visitor)
        WHERE event='market_tool_saved' AND at>=tried) AS tool_saved,
    (SELECT count(*) FROM radar) AS radar_view,
    (SELECT count(*) FROM reviews) AS radar_review,
    (SELECT count(DISTINCT visitor) FROM events JOIN reviews USING(visitor)
        WHERE event='market_radar_saved' AND at>=reviewed) AS radar_saved
FROM bounds;

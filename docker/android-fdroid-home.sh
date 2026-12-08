#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu
cd /data/data/com.android.launcher3/databases
sqlite3 launcher_4_by_4.db "
WITH aurora AS (
  SELECT * FROM favorites
  WHERE container = -100 AND profileId = 0 AND itemType = 0
    AND intent LIKE '%component=com.aurora.store/%' ORDER BY screen, _id LIMIT 1
), neighbor AS (
  SELECT cellX - 1 AS x, 0 AS priority FROM aurora
  UNION ALL SELECT cellX + 1, 1 FROM aurora
)
INSERT INTO favorites (title, intent, container, screen, cellX, cellY, spanX, spanY, itemType, profileId, modified)
SELECT 'F-Droid', '#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;launchFlags=0x10200000;package=org.fdroid.fdroid;component=org.fdroid.fdroid/org.fdroid.IconActivity;end',
       a.container, a.screen, n.x, a.cellY, 1, 1, 0, a.profileId, strftime('%s','now') * 1000
FROM aurora a, neighbor n
WHERE n.x BETWEEN 0 AND 3
  AND NOT EXISTS (SELECT 1 FROM favorites WHERE profileId = a.profileId AND intent LIKE '%component=org.fdroid.fdroid/%')
  AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.container = a.container AND f.screen = a.screen
                  AND n.x BETWEEN f.cellX AND f.cellX + f.spanX - 1 AND a.cellY BETWEEN f.cellY AND f.cellY + f.spanY - 1)
ORDER BY n.priority LIMIT 1;"
# A removed shortcut stays removed on later boots.
touch .undroid-fdroid-home

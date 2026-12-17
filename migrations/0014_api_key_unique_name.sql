-- Migration number: 0014 	 2026-12-17T13:21:34.261Z
-- Production had no duplicate (userId, name) pairs when this was written
CREATE UNIQUE INDEX "ApiKey_userId_name_key" ON "ApiKey"("userId", "name");

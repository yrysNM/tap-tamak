-- Page views and button clicks of the landing site, for the CRM "Site analytics" page.
CREATE TYPE "SiteEventType" AS ENUM ('VIEW', 'CLICK');

CREATE TABLE "SiteEvent" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "visitorId" UUID NOT NULL,
    "type" "SiteEventType" NOT NULL,
    "page" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "source" TEXT,
    "button" TEXT,
    "place" TEXT,

    CONSTRAINT "SiteEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SiteEvent_at_idx" ON "SiteEvent"("at");

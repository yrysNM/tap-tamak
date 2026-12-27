-- One row per minute with the server load, for the CRM "Server" page. Old rows are deleted by the API.
CREATE TABLE IF NOT EXISTS "ServerMetric" (
    "at" TIMESTAMP(3) NOT NULL,
    "cpuPercent" DOUBLE PRECISION,
    "cpuStealPercent" DOUBLE PRECISION,
    "memPercent" DOUBLE PRECISION,
    "swapPercent" DOUBLE PRECISION,
    "requests" INTEGER NOT NULL,
    "errors" INTEGER NOT NULL,
    "p95Ms" DOUBLE PRECISION,

    CONSTRAINT "ServerMetric_pkey" PRIMARY KEY ("at")
);

import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { prisma } from "@/lib/prisma";

type RateLimitOptions = {
  scope: string;
  identifier: string;
  limit: number;
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: Date;
};

function hashIdentifier(scope: string, identifier: string): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is required to hash rate-limit identifiers");
  }

  return createHmac("sha256", secret).update(`${scope}:${identifier}`).digest("hex");
}

export function getVercelClientIp(headers: Pick<Headers, "get">): string | null {
  const forwardedFor = headers.get("x-vercel-forwarded-for");
  const ip = forwardedFor?.split(",")[0]?.trim();
  return ip && isIP(ip) ? ip : null;
}

export async function consumeRateLimit(
  options: RateLimitOptions
): Promise<RateLimitResult> {
  const { scope, identifier, limit, windowMs } = options;
  if (
    !scope ||
    !identifier ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    !Number.isFinite(windowMs) ||
    windowMs < 1
  ) {
    throw new Error("Invalid rate-limit configuration");
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + windowMs);
  const key = hashIdentifier(scope, identifier);
  const rows = await prisma.$queryRaw<{ count: number; expiresAt: Date }[]>`
    INSERT INTO "RateLimitBucket" ("scope", "key", "count", "windowStart", "expiresAt", "updatedAt")
    VALUES (${scope}, ${key}, 1, ${now}, ${expiresAt}, ${now})
    ON CONFLICT ("scope", "key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN 1
        ELSE "RateLimitBucket"."count" + 1
      END,
      "windowStart" = CASE
        WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN ${now}
        ELSE "RateLimitBucket"."windowStart"
      END,
      "expiresAt" = CASE
        WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN ${expiresAt}
        ELSE "RateLimitBucket"."expiresAt"
      END,
      "updatedAt" = ${now}
    RETURNING "count", "expiresAt"
  `;

  const bucket = rows[0];
  if (!bucket) {
    throw new Error("Rate-limit query did not return a bucket");
  }

  if (Math.random() < 0.01) {
    try {
      await prisma.$executeRaw`
        WITH expired AS (
          SELECT "scope", "key" FROM "RateLimitBucket"
          WHERE "expiresAt" <= ${now}
          ORDER BY "expiresAt"
          LIMIT 100
        )
        DELETE FROM "RateLimitBucket" AS bucket
        USING expired
        WHERE bucket."scope" = expired."scope" AND bucket."key" = expired."key"
      `;
    } catch (error) {
      console.error("[consumeRateLimit.cleanup]", error);
    }
  }

  const retryAfterSeconds = Math.max(
    0,
    Math.ceil((bucket.expiresAt.getTime() - now.getTime()) / 1000)
  );
  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds,
    resetAt: bucket.expiresAt,
  };
}

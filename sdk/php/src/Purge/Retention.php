<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Purge;

/** Soft-deleted items can be restored for this long; afterwards they are purged. */
final class Retention
{
    public const DAYS = 30;

    public static function cutoff(?\DateTimeImmutable $now = null): \DateTimeImmutable
    {
        return ($now ?? new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->modify(sprintf('-%d days', self::DAYS));
    }
}

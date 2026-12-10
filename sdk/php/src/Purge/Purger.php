<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Purge;

use Symfony\Component\DependencyInjection\Attribute\AutoconfigureTag;

/**
 * Removes for good what was soft-deleted before the cutoff, recording a `*.purged` event per
 * item. Every implementation in a service runs daily (PurgeSchedule) and with `purge:deleted`.
 */
#[AutoconfigureTag('platform.purger')]
interface Purger
{
    /** @return int how many items were purged */
    public function purge(\DateTimeImmutable $deletedBefore): int;

    /** What is purged, for logs and the command output ("greetings"). */
    public function name(): string;
}

<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Purge;

use Symfony\Component\Scheduler\Attribute\AsSchedule;
use Symfony\Component\Scheduler\RecurringMessage;
use Symfony\Component\Scheduler\Schedule;
use Symfony\Component\Scheduler\ScheduleProviderInterface;

/** Daily purge at 03:00 UTC; the worker consumes the `scheduler_default` transport. */
#[AsSchedule('default')]
final class PurgeSchedule implements ScheduleProviderInterface
{
    public function getSchedule(): Schedule
    {
        $first = new \DateTimeImmutable('today 03:00', new \DateTimeZone('UTC'));

        return (new Schedule())->add(RecurringMessage::every('1 day', new PurgeDeleted(), from: $first));
    }
}

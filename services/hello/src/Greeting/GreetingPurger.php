<?php

declare(strict_types=1);

namespace App\Greeting;

use Doctrine\DBAL\Connection;
use PersonalHub\Sdk\Events\EventRecorder;
use PersonalHub\Sdk\Purge\Purger;

/** Greetings deleted before the cutoff are removed for good. */
final class GreetingPurger implements Purger
{
    public function __construct(private readonly Connection $db, private readonly EventRecorder $events)
    {
    }

    public function name(): string
    {
        return 'greetings';
    }

    public function purge(\DateTimeImmutable $deletedBefore): int
    {
        return $this->db->transactional(function (Connection $db) use ($deletedBefore): int {
            $ids = $db->fetchFirstColumn('DELETE FROM greetings WHERE deleted_at < ? RETURNING id', [$deletedBefore->format('c')]);
            foreach ($ids as $id) {
                $this->events->record('hello.greeting.purged', (string) $id, ['id' => $id]);
            }

            return count($ids);
        });
    }
}

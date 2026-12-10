<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Purge;

use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\AutowireIterator;
use Symfony\Component\Messenger\Attribute\AsMessageHandler;

/** Runs every Purger of the service: on the daily schedule, and from `purge:deleted`. */
#[AsMessageHandler]
final class PurgeRunner
{
    /** @param iterable<Purger> $purgers */
    public function __construct(
        #[AutowireIterator('platform.purger')] private readonly iterable $purgers,
        private readonly LoggerInterface $logger,
    ) {
    }

    public function __invoke(PurgeDeleted $message): void
    {
        $this->run();
    }

    /** @return array<string, int> purged count per purger */
    public function run(?\DateTimeImmutable $now = null): array
    {
        $cutoff = Retention::cutoff($now);
        $counts = [];
        foreach ($this->purgers as $purger) {
            $counts[$purger->name()] = $purger->purge($cutoff);
        }
        $this->logger->info('Purged items deleted before ' . $cutoff->format('c'), ['purged' => $counts]);

        return $counts;
    }
}

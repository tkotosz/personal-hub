<?php

declare(strict_types=1);

namespace App\Http;

use Artprima\PrometheusMetricsBundle\Metrics\Renderer;
use Doctrine\DBAL\Connection;
use Prometheus\CollectorRegistry;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Attribute\AsController;
use Symfony\Component\Routing\Attribute\Route;

/** Contract endpoints for operations: health and Prometheus metrics. */
#[AsController]
final class OperationsController
{
    public function __construct(
        private readonly Connection $db,
        private readonly CollectorRegistry $metrics,
        private readonly Renderer $renderer,
        private readonly string $messageBrokerHost,
    ) {
    }

    #[Route('/health', methods: ['GET'])]
    public function health(): JsonResponse
    {
        $checks = [
            'database' => $this->check(fn () => $this->db->fetchOne('SELECT 1')),
            'message-broker' => $this->check(function (): void {
                $socket = @fsockopen($this->messageBrokerHost, 5672, $errno, $error, 1.0);
                if ($socket === false) {
                    throw new \RuntimeException($error);
                }
                fclose($socket);
            }),
        ];
        $ok = !in_array('down', $checks, true);

        return new JsonResponse(['status' => $ok ? 'ok' : 'down', 'checks' => $checks], $ok ? 200 : 503);
    }

    /** Request metrics come from the bundle; the gauges are read from the database at scrape time. */
    #[Route('/metrics', methods: ['GET'])]
    public function metrics(): Response
    {
        $greetings = $this->metrics->getOrRegisterGauge('hello', 'greetings', 'Greetings by state.', ['state']);
        $counts = $this->db->fetchAssociative(<<<'SQL'
            SELECT
                count(*) FILTER (WHERE deleted_at IS NULL AND published_at IS NULL) AS draft,
                count(*) FILTER (WHERE deleted_at IS NULL AND published_at IS NOT NULL) AS published,
                count(*) FILTER (WHERE deleted_at IS NOT NULL) AS deleted
            FROM greetings
            SQL) ?: [];
        foreach ($counts as $state => $count) {
            $greetings->set((int) $count, [(string) $state]);
        }
        $this->metrics->getOrRegisterGauge('hello', 'outbox_pending', 'Events not yet sent to the message broker.')
            ->set((int) $this->db->fetchOne("SELECT count(*) FROM messenger_messages WHERE queue_name = 'outbox' AND delivered_at IS NULL"));
        $this->metrics->getOrRegisterGauge('hello', 'failed_messages', 'Messages that failed and wait for a retry by hand.')
            ->set((int) $this->db->fetchOne("SELECT count(*) FROM messenger_messages WHERE queue_name = 'failed'"));

        return $this->renderer->renderResponse();
    }

    private function check(callable $probe): string
    {
        try {
            $probe();

            return 'ok';
        } catch (\Throwable) {
            return 'down';
        }
    }
}

<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Events;

use CloudEvents\V1\CloudEvent;
use Doctrine\DBAL\Connection;
use OpenTelemetry\API\Trace\Propagation\TraceContextPropagator;
use PersonalHub\Sdk\Http\CorrelationId;
use Symfony\Component\Messenger\MessageBusInterface;
use Symfony\Component\Uid\Uuid;

/**
 * Records a CloudEvent in the outbox (Messenger's Doctrine transport, routed by the service's
 * messenger config). Call it inside the transaction of the change it describes: the
 * transport uses the same database connection, so the event is stored with the change.
 */
final class EventRecorder
{
    public function __construct(
        private readonly MessageBusInterface $bus,
        private readonly Connection $db,
        private readonly CorrelationId $correlationId,
        private readonly string $serviceName,
    ) {
    }

    /**
     * @param string $type `service.entity.pastTenseAction`, also the routing key
     * @param array<string, mixed> $data thin payload: ids and key fields only
     */
    public function record(string $type, string $subject, array $data): void
    {
        if (!$this->db->isTransactionActive()) {
            throw new \LogicException('EventRecorder::record() must run inside the transaction of the change it describes.');
        }
        $carrier = [];
        TraceContextPropagator::getInstance()->inject($carrier);
        $extensions = array_filter([
            'traceparent' => $carrier['traceparent'] ?? null,
            'correlationid' => $this->correlationId->current(),
        ], static fn (?string $value) => $value !== null);

        $this->bus->dispatch(new CloudEventMessage(new CloudEvent(
            id: Uuid::v7()->toRfc4122(),
            source: $this->serviceName,
            type: $type,
            data: $data,
            dataContentType: 'application/json',
            subject: $subject,
            time: new \DateTimeImmutable('now', new \DateTimeZone('UTC')),
            extensions: $extensions,
        )));
    }
}

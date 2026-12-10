<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Events;

use CloudEvents\V1\CloudEventImmutable;
use OpenTelemetry\API\Globals;
use OpenTelemetry\API\Trace\Propagation\TraceContextPropagator;
use OpenTelemetry\API\Trace\SpanKind;
use Psr\Log\LoggerInterface;
use Symfony\Component\Messenger\Attribute\AsMessageHandler;
use Symfony\Component\Messenger\Bridge\Amqp\Transport\AmqpStamp;
use Symfony\Component\Messenger\MessageBusInterface;
use Symfony\Component\Messenger\Stamp\TransportNamesStamp;

/**
 * Runs in the service's worker: takes each event from the outbox and sends it to the
 * `events` exchange (routing key = type). The span continues the trace of the change that
 * recorded the event, and the message carries this span as its trace parent.
 */
#[AsMessageHandler(fromTransport: 'outbox')]
final class ForwardToBroker
{
    public function __construct(
        private readonly MessageBusInterface $bus,
        private readonly LoggerInterface $logger,
    ) {
    }

    public function __invoke(CloudEventMessage $message): void
    {
        $event = $message->event;
        $recorded = $event->getExtension('traceparent');
        $parent = TraceContextPropagator::getInstance()->extract(is_string($recorded) ? ['traceparent' => $recorded] : []);
        $span = Globals::tracerProvider()->getTracer('personal-hub/sdk')
            ->spanBuilder('publish ' . $event->getType())
            ->setParent($parent)
            ->setSpanKind(SpanKind::KIND_PRODUCER)
            ->setAttribute('messaging.system', 'rabbitmq')
            ->setAttribute('messaging.destination.name', 'events')
            ->setAttribute('messaging.message.id', $event->getId())
            ->startSpan();
        $scope = $span->activate();
        try {
            $carrier = [];
            TraceContextPropagator::getInstance()->inject($carrier);
            $extensions = $event->getExtensions();
            $extensions['traceparent'] = $carrier['traceparent'] ?? $recorded;
            $forwarded = new CloudEventMessage(CloudEventImmutable::createFromInterface($event)->withExtensions(array_filter($extensions, static fn ($v) => $v !== null)));

            $this->bus->dispatch($forwarded, [
                new TransportNamesStamp(['events']),
                new AmqpStamp($event->getType(), AMQP_NOPARAM, [
                    'content_type' => 'application/cloudevents+json',
                    'delivery_mode' => 2,
                    'message_id' => $event->getId(),
                ]),
            ]);
            $this->logger->info('Event sent', ['type' => $event->getType(), 'eventId' => $event->getId()]);
        } finally {
            $scope->detach();
            $span->end();
        }
    }
}
